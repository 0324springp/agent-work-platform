/**
 * 能力闸门 —— 开关语义、判定结论与二次确认协议（纯逻辑）。
 *
 * 本轮的设计原则是「先观察，再拦截」：
 * 第一版闸门**只记录不拦截**，所有判定结果写进本地审计日志，
 * 不阻断任何现有操作。拦截逻辑在这里是完整实现的，只是默认不启用。
 *
 * 两个开关互相独立，默认都关：
 * - enforce（拦截）：路径越界的调用直接被主进程拒绝。
 * - requireConfirmation（二次确认）：破坏性档的调用必须带有效的确认令牌。
 * 审计留痕（audit）默认开，且独立于上面两个开关。
 *
 * 环境变量可以覆盖持久化的设置（用于一次性强制开启，无需改设置）：
 * - AWP_GATE_AUDIT=0|1
 * - AWP_GATE_ENFORCE=0|1
 * - AWP_GATE_REQUIRE_CONFIRMATION=0|1
 *
 * 优先级：环境变量 > 持久化设置 > 默认值。
 */

import type { CapabilityLevel } from './capabilities'
import {
  classifyOperation,
  type OperationContext,
  type OperationPath,
  type OperationReason,
  type OperationReasonCode,
  type OperationVerdict
} from './operations'

/** 闸门档位（写进审计日志，用来还原「当时处在什么策略下」） */
export type GateMode =
  /** 只记录不拦截 */
  | 'observe'
  /** 拦截越界路径 */
  | 'enforce'
  /** 破坏性操作需要二次确认 */
  | 'confirm'
  /** 两者都开 */
  | 'enforce+confirm'

/** 闸门开关 */
export interface GateSettings {
  /** 是否写审计日志，默认 true */
  audit: boolean
  /** 是否真正拦截，默认 false */
  enforce: boolean
  /** 破坏性操作是否需要二次确认，默认 false */
  requireConfirmation: boolean
}

/** 默认值：只观察，不拦截 */
export const DEFAULT_GATE_SETTINGS: GateSettings = Object.freeze({
  audit: true,
  enforce: false,
  requireConfirmation: false
})

/** 环境变量名 */
export const GATE_ENV_KEYS = {
  audit: 'AWP_GATE_AUDIT',
  enforce: 'AWP_GATE_ENFORCE',
  requireConfirmation: 'AWP_GATE_REQUIRE_CONFIRMATION'
} as const

/** 闸门的处置动作 */
export type GateAction = 'allow' | 'block' | 'require-confirmation'

/** 判定结论 */
export interface GateDecision {
  channel: string
  /** 当前档位 */
  mode: GateMode
  /** 处置动作 */
  action: GateAction
  /** 综合判定后的能力等级 */
  capability: CapabilityLevel
  /** 登记表里的基线等级 */
  baseCapability: CapabilityLevel
  /** 通道是否已登记 */
  known: boolean
  /** 是否触及允许根之外的路径 */
  outsideRoots: boolean
  /** 该通道按登记表是否属于破坏性 */
  requiresConfirmation: boolean
  /** 结构化原因 */
  reasons: OperationReason[]
  /** 涉及的路径 */
  paths: OperationPath[]
  /** 判定时的开关快照 */
  settings: GateSettings
  /** 原始判定结论 */
  verdict: OperationVerdict
}

/** 根据开关组合算出档位 */
export function resolveGateMode(settings: GateSettings): GateMode {
  if (settings.enforce && settings.requireConfirmation) return 'enforce+confirm'
  if (settings.enforce) return 'enforce'
  if (settings.requireConfirmation) return 'confirm'
  return 'observe'
}

function readBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value === 'true' || value === '1' || value === 'on' || value === 'yes') return true
  if (value === 'false' || value === '0' || value === 'off' || value === 'no') return false
  return null
}

/**
 * 从任意输入解析开关（设置页存的是 JSON 字符串，IPC 传的是对象）。
 * 认不出来的字段一律回落到默认值 —— 宁可少拦也不要因为配置脏了就崩。
 */
export function parseGateSettings(raw: unknown): GateSettings {
  let source: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') return { ...DEFAULT_GATE_SETTINGS }
    try {
      source = JSON.parse(trimmed)
    } catch {
      return { ...DEFAULT_GATE_SETTINGS }
    }
  }
  if (!source || typeof source !== 'object') return { ...DEFAULT_GATE_SETTINGS }
  const record = source as Record<string, unknown>
  const audit = readBoolean(record.audit)
  const enforce = readBoolean(record.enforce)
  const requireConfirmation = readBoolean(record.requireConfirmation)
  return {
    audit: audit ?? DEFAULT_GATE_SETTINGS.audit,
    enforce: enforce ?? DEFAULT_GATE_SETTINGS.enforce,
    requireConfirmation: requireConfirmation ?? DEFAULT_GATE_SETTINGS.requireConfirmation
  }
}

/** 环境变量覆盖持久化设置 */
export function applyEnvOverrides(
  settings: GateSettings,
  env: Record<string, string | undefined>
): GateSettings {
  const next: GateSettings = { ...settings }
  const audit = readBoolean(env[GATE_ENV_KEYS.audit])
  const enforce = readBoolean(env[GATE_ENV_KEYS.enforce])
  const requireConfirmation = readBoolean(env[GATE_ENV_KEYS.requireConfirmation])
  if (audit !== null) next.audit = audit
  if (enforce !== null) next.enforce = enforce
  if (requireConfirmation !== null) next.requireConfirmation = requireConfirmation
  return next
}

/**
 * 判定一次通道调用。
 *
 * - 判定本身复用 operations.ts 的 classifyOperation（fail-closed）。
 * - enforce 关着时，一切放行（只记录），这是本轮的默认行为。
 * - enforce 开着时：通道没登记 / 路径越界 → 直接拒绝。
 * - requireConfirmation 开着时：破坏性档的调用需要二次确认。
 */
export function evaluateGate(
  channel: string,
  args: unknown,
  context: OperationContext = {},
  settings: GateSettings = DEFAULT_GATE_SETTINGS
): GateDecision {
  const verdict = classifyOperation(channel, args, context)
  const mode = resolveGateMode(settings)

  let action: GateAction = 'allow'
  if (settings.enforce && !verdict.known) {
    // 未登记的通道按 fail-closed 处理：拦截
    action = 'block'
  } else if (settings.enforce && verdict.outsideRoots) {
    // 路径越界不给「确认后放行」的机会，直接拒绝
    action = 'block'
  } else if (settings.requireConfirmation && verdict.requiresConfirmation) {
    action = 'require-confirmation'
  }

  return {
    channel,
    mode,
    action,
    capability: verdict.capability,
    baseCapability: verdict.baseCapability,
    known: verdict.known,
    outsideRoots: verdict.outsideRoots,
    requiresConfirmation: verdict.requiresConfirmation,
    reasons: verdict.reasons,
    paths: verdict.paths,
    settings: { ...settings },
    verdict
  }
}

/* ------------------------------ 参数指纹 ---------------------------------- */

/** 稳定序列化（键排序），保证同样的参数得到同样的指纹 */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map((item) => stableStringify(item)).join(',') + ']'
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return (
    '{' +
    keys
      .map((key) => JSON.stringify(key) + ':' + stableStringify(record[key]))
      .join(',') +
    '}'
  )
}

/** FNV-1a 32 位哈希，够用来做「是不是同一组参数」的判定 */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 参数指纹：确认令牌只对同一组参数有效 */
export function fingerprintArgs(args: unknown): string {
  return fnv1a(stableStringify(args))
}

/* --------------------------- 二次确认协议 --------------------------------- */

/** 主进程拒绝未确认的破坏性调用时，错误消息里的标记 */
export const CONFIRM_REQUIRED_MARKER = '[AWP_CONFIRM_REQUIRED]'

/** 挑战载荷：渲染层拿到它去弹确认框，用户同意后带着令牌回调主进程 */
export interface ConfirmRequestPayload {
  /** 挑战 id */
  challengeId: string
  /** 一次性令牌（主进程签发，渲染层无法伪造） */
  token: string
  /** 被拦截的通道 */
  channel: string
  /** 该通道的能力等级 */
  capability: CapabilityLevel
  /** 面向人的一句话说明 */
  summary: string
  /** 涉及的路径 */
  paths: { argument: string; resolved: string; inside: boolean }[]
}

/** 把挑战载荷编码进错误消息（Electron 跨进程只保证传字符串） */
export function encodeConfirmRequired(payload: ConfirmRequestPayload): string {
  return CONFIRM_REQUIRED_MARKER + JSON.stringify(payload)
}

/** 从错误消息里解出挑战载荷；不是确认挑战就返回 null */
export function decodeConfirmRequired(message: unknown): ConfirmRequestPayload | null {
  if (typeof message !== 'string') return null
  const index = message.indexOf(CONFIRM_REQUIRED_MARKER)
  if (index < 0) return null
  const tail = message.slice(index + CONFIRM_REQUIRED_MARKER.length)
  // Electron 可能给消息加前后缀，JSON 一定是最后一段
  const start = tail.indexOf('{')
  if (start < 0) return null
  const candidate = tail.slice(start)
  try {
    const parsed = JSON.parse(candidate) as ConfirmRequestPayload
    if (!parsed || typeof parsed.challengeId !== 'string') return null
    if (typeof parsed.token !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

/* ----------------------------- 审计记录 ----------------------------------- */

/** 写进审计日志的一条记录 */
export interface AuditRecord {
  /** ISO 时间 */
  ts: string
  /** 通道名 */
  channel: string
  /** 判定等级 */
  capability: CapabilityLevel
  /** 登记表基线等级 */
  baseCapability: CapabilityLevel
  /** 处置动作 */
  action: GateAction
  /** 当时的闸门档位 */
  mode: GateMode
  /** 原因码 */
  reasons: OperationReasonCode[]
  /** 原因说明 */
  messages: string[]
  /** 涉及的路径 */
  paths: {
    argument: string
    raw: string
    resolved: string
    scope: string
    access: string
    /** 是否落在允许根内 */
    inside: boolean
    root: string | null
  }[]
  /** 是否在根外 */
  outsideRoots: boolean
  /** 本次调用是否带着有效确认 */
  confirmed: boolean
  /** 当时的开关状态 */
  switches: {
    audit: boolean
    enforce: boolean
    requireConfirmation: boolean
  }
}

/** 把判定结论转成一条审计记录 */
export function toAuditRecord(
  decision: GateDecision,
  options: { ts?: string; confirmed?: boolean } = {}
): AuditRecord {
  return {
    ts: options.ts ?? new Date().toISOString(),
    channel: decision.channel,
    capability: decision.capability,
    baseCapability: decision.baseCapability,
    action: decision.action,
    mode: decision.mode,
    reasons: decision.reasons.map((reason) => reason.code),
    messages: decision.reasons.map((reason) => reason.message),
    paths: decision.paths.map((item) => ({
      argument: item.argument,
      raw: item.raw,
      resolved: item.resolved,
      scope: item.scope,
      access: item.access,
      inside: item.inside,
      root: item.root
    })),
    outsideRoots: decision.outsideRoots,
    confirmed: options.confirmed ?? false,
    switches: {
      audit: decision.settings.audit,
      enforce: decision.settings.enforce,
      requireConfirmation: decision.settings.requireConfirmation
    }
  }
}
