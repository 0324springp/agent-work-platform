import { randomBytes, randomUUID } from 'node:crypto'
import {
  applyEnvOverrides,
  capabilityOf,
  describeVerdict,
  encodeConfirmRequired,
  evaluateGate,
  fingerprintArgs,
  parseGateSettings,
  toAuditRecord,
  type ConfirmRequestPayload,
  type GateDecision,
  type GateSettings,
  type OperationContext
} from '@awp/core'
import { getSetting, setSetting } from './db/repositories'
import { writeAuditRecord } from './audit'
import { buildOperationContext } from './permissions'
import { resolveRepoPath } from './changes/repos'
import { createLogger } from './logger'

const log = createLogger('gate')

/** 闸门设置在设置表里的键 */
export const GATE_SETTINGS_KEY = 'security.gate'

/** 确认挑战的有效期（1 分钟） */
export const CHALLENGE_TTL_MS = 60_000

let cachedSettings: GateSettings | null = null

/**
 * 读取当前生效的闸门设置：持久化值 + 环境变量覆盖。
 * 优先级：环境变量 > 持久化设置 > 默认值（默认只记录不拦截）。
 */
export function readGateSettings(): GateSettings {
  const stored = parseGateSettings(getSetting(GATE_SETTINGS_KEY))
  const resolved = applyEnvOverrides(stored, process.env)
  cachedSettings = resolved
  return resolved
}

/** 取当前生效的设置（带缓存，避免每次 IPC 都读一次库） */
export function currentGateSettings(): GateSettings {
  if (!cachedSettings) return readGateSettings()
  return cachedSettings
}

/** 写入闸门设置（只改设置本身，不改任何既有数据） */
export function writeGateSettings(patch: Partial<GateSettings>): GateSettings {
  const base = parseGateSettings(getSetting(GATE_SETTINGS_KEY))
  const next: GateSettings = {
    audit: patch.audit ?? base.audit,
    enforce: patch.enforce ?? base.enforce,
    requireConfirmation: patch.requireConfirmation ?? base.requireConfirmation
  }
  setSetting(GATE_SETTINGS_KEY, JSON.stringify(next))
  cachedSettings = applyEnvOverrides(next, process.env)
  log.info('更新闸门设置', {
    enforce: cachedSettings.enforce,
    requireConfirmation: cachedSettings.requireConfirmation,
    audit: cachedSettings.audit
  })
  return cachedSettings
}

function readStringArg(args: unknown, name: string): string | null {
  if (!args || typeof args !== 'object') return null
  const value = (args as Record<string, unknown>)[name]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * 组装判定上下文。
 *
 * 只有声明了路径参数的通道才需要上下文，其余通道不必查库。
 * git 通道的根是「repoId 反查出来的仓库根」，不是工作区根 ——
 * 两者不是一回事，用工作区根判会把合法的仓库内路径误判成越界。
 */
function buildContext(channel: string, args: unknown): OperationContext {
  const definition = capabilityOf(channel)
  if (!definition?.pathArgs?.length) return {}

  const repoId = readStringArg(args, 'repoId')
  if (repoId) {
    try {
      const repoRoot = resolveRepoPath(repoId)
      return {
        repoRoot,
        workspaceRoot: repoRoot,
        appDataRoot: buildOperationContext().appDataRoot,
        extraRoots: buildOperationContext().extraRoots,
        realpath: buildOperationContext().realpath,
        flavor: 'win32'
      }
    } catch {
      // 仓库 id 不在白名单：交给 handler 抛错，这里不重复处理
    }
  }
  return buildOperationContext()
}

/** 判定一次通道调用（不写日志） */
export function evaluateChannelCall(channel: string, args: unknown): GateDecision {
  return evaluateGate(channel, args, buildContext(channel, args), currentGateSettings())
}

/** 写一条审计记录（审计开关关着时不写） */
export function auditDecision(decision: GateDecision, confirmed = false): void {
  if (!decision.settings.audit) return
  writeAuditRecord(toAuditRecord(decision, { confirmed }))
}

/* --------------------------- 二次确认挑战 --------------------------------- */

interface PendingChallenge {
  id: string
  token: string
  channel: string
  /** 参数指纹：确认只对同一组参数有效 */
  fingerprint: string
  expiresAt: number
  approved: boolean
}

const challenges = new Map<string, PendingChallenge>()

function purgeChallenges(now = Date.now()): void {
  for (const [id, item] of challenges) {
    if (item.expiresAt <= now) challenges.delete(id)
  }
}

/** 签发一次确认挑战（令牌只有主进程知道，渲染层伪造不了） */
export function issueChallenge(
  channel: string,
  args: unknown,
  decision: GateDecision
): ConfirmRequestPayload {
  purgeChallenges()
  const id = randomUUID()
  const token = randomBytes(24).toString('hex')
  challenges.set(id, {
    id,
    token,
    channel,
    fingerprint: fingerprintArgs(args),
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
    approved: false
  })
  return {
    challengeId: id,
    token,
    channel,
    capability: decision.capability,
    summary: describeVerdict(decision.verdict),
    paths: decision.paths.map((item) => ({
      argument: item.argument,
      resolved: item.resolved,
      inside: item.inside
    }))
  }
}

/**
 * 用户在界面上点了「确认」：主进程校验挑战 id + 令牌。
 * 令牌不匹配、挑战过期、挑战不存在，一律拒绝。
 */
export function approveChallenge(challengeId: string, token: string): boolean {
  purgeChallenges()
  const challenge = challenges.get(challengeId)
  if (!challenge) {
    log.warn('确认挑战不存在或已过期', { challengeId })
    return false
  }
  if (challenge.token !== token) {
    log.warn('确认令牌不匹配', { challengeId, channel: challenge.channel })
    return false
  }
  challenge.approved = true
  log.info('用户确认破坏性操作', { challengeId, channel: challenge.channel })
  return true
}

/**
 * 消费一次已批准的挑战。
 * 只有「通道相同 + 参数指纹相同 + 未过期」的批准才算数，且只能用一次。
 */
export function consumeApproval(channel: string, args: unknown): boolean {
  purgeChallenges()
  const fingerprint = fingerprintArgs(args)
  for (const [id, challenge] of challenges) {
    if (!challenge.approved) continue
    if (challenge.channel !== channel) continue
    if (challenge.fingerprint !== fingerprint) continue
    challenges.delete(id)
    return true
  }
  return false
}

/** 闸门的最终判定结果 */
export interface GateGuardResult {
  decision: GateDecision
  /** 是否需要用户二次确认 */
  needsConfirmation: boolean
  /** 确认请求载荷 */
  request: ConfirmRequestPayload | null
  /** 该拒绝时抛出的错误消息 */
  errorMessage: string | null
}

/** 拒绝时的说明 */
function blockMessage(decision: GateDecision): string {
  const details = decision.reasons
    .filter((reason) => reason.severity !== 'info')
    .map((reason) => reason.message)
    .join('；')
  return '操作被安全闸门拒绝：' + (details || decision.channel)
}

/**
 * 闸门主入口：IPC 注册处每条通道都过这里。
 *
 * 本轮默认（enforce=false、requireConfirmation=false）只会写审计日志，不拦截任何操作。
 * 拦截与二次确认的实现是完整的，只是开关默认关着。
 */
export function guardChannelCall(channel: string, args: unknown): GateGuardResult {
  const decision = evaluateChannelCall(channel, args)

  if (decision.action === 'require-confirmation') {
    if (consumeApproval(channel, args)) {
      // 用户已经确认过：这次调用放行，审计里记成 allow + confirmed=true
      const allowed: GateDecision = { ...decision, action: 'allow' }
      auditDecision(allowed, true)
      return { decision: allowed, needsConfirmation: false, request: null, errorMessage: null }
    }
    const request = issueChallenge(channel, args, decision)
    auditDecision(decision, false)
    return {
      decision,
      needsConfirmation: true,
      request,
      errorMessage: encodeConfirmRequired(request)
    }
  }

  auditDecision(decision, false)

  if (decision.action === 'block') {
    return {
      decision,
      needsConfirmation: false,
      request: null,
      errorMessage: blockMessage(decision)
    }
  }

  return { decision, needsConfirmation: false, request: null, errorMessage: null }
}
