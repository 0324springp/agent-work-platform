/**
 * 危险操作判定器 —— 给定「通道名 + 参数」，判断这次调用会不会越界或属于破坏性。
 *
 * 这一层刻意做成纯函数：
 * - 不 import electron，不 import node:fs（链接解析靠注入 realpath）；
 * - 不读数据库，不看全局状态（工作区根、仓库根都由调用方传进来）。
 * 好处是可以在单测里把 Windows 的各种路径陷阱一个一个喂进去，
 * 下一轮真正把闸门接到 main 侧时，判定的语义不需要再改。
 *
 * 判定分两步：
 * 1. 查能力登记表拿「这条通道本来是什么档」；
 * 2. 拿通道声明的路径参数做范围检查，越界就往 destructive 升。
 *
 * fail-closed：查不到登记、找不到根、无法确认路径范围，一律按最严格处理。
 */

import {
  capabilityOf,
  maxCapability,
  type CapabilityLevel,
  type PathAccess,
  type PathArgumentScope,
  type PathArgumentSpec
} from './capabilities'
import {
  canonicalPath,
  checkPathInside,
  resolveRelativePath,
  type CanonicalPath,
  type PathCheckReason,
  type PathFlavor
} from './paths'

export type OperationReasonCode =
  | 'capability-read'
  | 'capability-write'
  | 'capability-destructive'
  | 'unknown-channel'
  | 'path-inside'
  | 'path-escape'
  | 'path-outside-root'
  | 'different-volume'
  | 'unc-mismatch'
  | 'not-absolute'
  | 'alternate-data-stream'
  | 'reserved-device-name'
  | 'short-name-unresolved'
  | 'link-escape'
  | 'root-unknown'

export type OperationSeverity = 'info' | 'warn' | 'block'

export interface OperationReason {
  /** 结论码 */
  code: OperationReasonCode
  /** info = 说明；warn = 无法确认；block = 明确越界 */
  severity: OperationSeverity
  /** 面向人的说明 */
  message: string
  /** 涉及的路径 */
  path?: string
}

/** 一次调用里涉及的一条路径 */
export interface OperationPath {
  /** 参数名 */
  argument: string
  /** 原始参数值 */
  raw: string
  /** 归一化后的绝对路径 */
  resolved: string
  /** 路径语义 */
  scope: PathArgumentScope
  /** 访问方式 */
  access: PathAccess
  /** 是否落在允许的根内 */
  inside: boolean
  /** 判定时使用的根 */
  root: string | null
}

export interface OperationContext {
  /** 当前工作区根 */
  workspaceRoot?: string | null
  /** 应用数据目录（默认可写根） */
  appDataRoot?: string | null
  /** git 仓库根（git:* 通道用） */
  repoRoot?: string | null
  /** 额外的允许根 */
  extraRoots?: string[]
  /** junction / symlink 解析器；不提供则不做链接判定 */
  realpath?: (path: string) => string
  /** 路径语义；缺省按路径形态推断 */
  flavor?: PathFlavor
  /** 是否区分大小写 */
  caseSensitive?: boolean
}

export interface OperationVerdict {
  /** 通道名 */
  channel: string
  /** 通道是否已登记 */
  known: boolean
  /** 登记表里给这条通道定的档 */
  baseCapability: CapabilityLevel
  /** 综合判定后的档（越界会升到 destructive） */
  capability: CapabilityLevel
  /** 是否需要二次确认 */
  requiresConfirmation: boolean
  /** 是否触及允许的根之外的路径 */
  outsideRoots: boolean
  /** 判定理由 */
  reasons: OperationReason[]
  /** 涉及的路径 */
  paths: OperationPath[]
}

const CHECK_REASON_MAP: Record<PathCheckReason, OperationReasonCode> = {
  inside: 'path-inside',
  'not-absolute': 'not-absolute',
  'root-not-absolute': 'root-unknown',
  'different-volume': 'different-volume',
  'unc-mismatch': 'unc-mismatch',
  'outside-root': 'path-escape',
  'alternate-data-stream': 'alternate-data-stream',
  'reserved-device-name': 'reserved-device-name',
  'short-name-unresolved': 'short-name-unresolved',
  'link-escape': 'link-escape'
}

/** 判定结果里只有「确认路径确实在根内」才不算异常 */
const BENIGN_REASONS: readonly OperationReasonCode[] = ['path-inside']

function readStringArg(args: unknown, name: string): string | null {
  if (!args || typeof args !== 'object') return null
  const value = (args as Record<string, unknown>)[name]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function pathOptions(context: OperationContext): {
  flavor?: PathFlavor
  caseSensitive?: boolean
  realpath?: (path: string) => string
} {
  return {
    flavor: context.flavor,
    caseSensitive: context.caseSensitive,
    realpath: context.realpath
  }
}

export interface PathEvaluation {
  path: OperationPath | null
  reasons: OperationReason[]
  escalate: boolean
}

/**
 * 按通道声明的路径语义检查一个参数值。
 *
 * 导出来是为了能单独测「绝对路径必须落在允许根内」这类规则，
 * 下一轮接闸门时也可以拿它做与通道无关的路径预检。
 */
export function evaluatePathScope(
  spec: PathArgumentSpec,
  args: unknown,
  context: OperationContext
): PathEvaluation {
  const reasons: OperationReason[] = []
  const raw = readStringArg(args, spec.name)
  if (raw === null) {
    // 参数缺失或不是字符串：zod schema 阶段就会拦，这里不重复判定
    return { path: null, reasons, escalate: false }
  }

  const options = pathOptions(context)

  if (spec.scope === 'workspace-root') {
    // 建立根的动作：不与既有根比较，只要求是绝对路径
    const resolved = canonicalPath(raw, options)
    if (!resolved.absolute) {
      reasons.push({
        code: 'not-absolute',
        severity: 'warn',
        message: '工作区路径不是绝对路径：' + resolved.path,
        path: resolved.path
      })
      return {
        path: {
          argument: spec.name,
          raw,
          resolved: resolved.path,
          scope: spec.scope,
          access: spec.access,
          inside: false,
          root: null
        },
        reasons,
        escalate: true
      }
    }
    reasons.push({
      code: 'path-inside',
      severity: 'info',
      message: '建立新的根目录：' + resolved.path,
      path: resolved.path
    })
    return {
      path: {
        argument: spec.name,
        raw,
        resolved: resolved.path,
        scope: spec.scope,
        access: spec.access,
        inside: true,
        root: resolved.path
      },
      reasons,
      escalate: false
    }
  }

  if (spec.scope === 'absolute') {
    const resolved = canonicalPath(raw, options)
    const roots = [context.workspaceRoot, context.appDataRoot, ...(context.extraRoots ?? [])].filter(
      (item): item is string => typeof item === 'string' && item.trim() !== ''
    )
    if (roots.length === 0) {
      reasons.push({
        code: 'root-unknown',
        severity: 'warn',
        message: '没有可用的允许根，无法确认绝对路径是否越界：' + resolved.path,
        path: resolved.path
      })
      return {
        path: {
          argument: spec.name,
          raw,
          resolved: resolved.path,
          scope: spec.scope,
          access: spec.access,
          inside: false,
          root: null
        },
        reasons,
        escalate: true
      }
    }
    for (const root of roots) {
      const check = checkPathInside(resolved.path, root, options)
      if (check.ok) {
        reasons.push({
          code: 'path-inside',
          severity: 'info',
          message: '路径在允许的根内：' + resolved.path,
          path: resolved.path
        })
        return {
          path: {
            argument: spec.name,
            raw,
            resolved: resolved.path,
            scope: spec.scope,
            access: spec.access,
            inside: true,
            root: check.root.path
          },
          reasons,
          escalate: false
        }
      }
    }
    reasons.push({
      code: 'path-outside-root',
      severity: 'block',
      message: '绝对路径不在任何允许的根内：' + resolved.path,
      path: resolved.path
    })
    return {
      path: {
        argument: spec.name,
        raw,
        resolved: resolved.path,
        scope: spec.scope,
        access: spec.access,
        inside: false,
        root: null
      },
      reasons,
      escalate: true
    }
  }

  // workspace-relative / repo-relative
  const root =
    spec.scope === 'repo-relative'
      ? (context.repoRoot ?? context.workspaceRoot ?? null)
      : (context.workspaceRoot ?? null)

  if (!root) {
    reasons.push({
      code: 'root-unknown',
      severity: 'warn',
      message: '没有可用的' + (spec.scope === 'repo-relative' ? '仓库根' : '工作区根') + '，无法确认路径范围',
      path: raw
    })
    return {
      path: {
        argument: spec.name,
        raw,
        resolved: raw,
        scope: spec.scope,
        access: spec.access,
        inside: false,
        root: null
      },
      reasons,
      escalate: true
    }
  }

  const resolved: CanonicalPath = resolveRelativePath(root, raw, options)
  const check = checkPathInside(resolved.path, root, options)
  const code = CHECK_REASON_MAP[check.reason]
  const severity: OperationSeverity = check.ok ? 'info' : check.reason === 'short-name-unresolved' ? 'warn' : 'block'
  reasons.push({
    code,
    severity,
    message: check.message,
    path: resolved.path
  })
  return {
    path: {
      argument: spec.name,
      raw,
      resolved: resolved.path,
      scope: spec.scope,
      access: spec.access,
      inside: check.ok,
      root: check.root.path
    },
    reasons,
    escalate: !BENIGN_REASONS.includes(code)
  }
}

/**
 * 判定一次通道调用。
 *
 * @param channel 通道名
 * @param args    调用参数（已经被 zod 校验过的对象）
 * @param context 上下文：工作区根 / 仓库根 / 应用数据目录 / 链接解析器
 */
export function classifyOperation(
  channel: string,
  args: unknown,
  context: OperationContext = {}
): OperationVerdict {
  const definition = capabilityOf(channel)
  if (!definition) {
    return {
      channel,
      known: false,
      baseCapability: 'destructive',
      capability: 'destructive',
      requiresConfirmation: true,
      outsideRoots: false,
      reasons: [
        {
          code: 'unknown-channel',
          severity: 'block',
          message: '通道没有登记能力等级，按最严格档处理：' + channel
        }
      ],
      paths: []
    }
  }

  const reasons: OperationReason[] = [
    {
      code: ('capability-' + definition.capability) as OperationReasonCode,
      severity: 'info',
      message: definition.reason
    }
  ]
  const paths: OperationPath[] = []
  let capability = definition.capability

  for (const spec of definition.pathArgs ?? []) {
    const evaluation = evaluatePathScope(spec, args, context)
    if (evaluation.path) paths.push(evaluation.path)
    reasons.push(...evaluation.reasons)
    if (evaluation.escalate) capability = maxCapability(capability, 'destructive')
  }

  return {
    channel,
    known: true,
    baseCapability: definition.capability,
    capability,
    requiresConfirmation: capability === 'destructive',
    outsideRoots: reasons.some((reason) =>
      ['path-escape', 'path-outside-root', 'link-escape'].includes(reason.code)
    ),
    reasons,
    paths
  }
}

/** 一行摘要，给日志与确认面板用 */
export function describeVerdict(verdict: OperationVerdict): string {
  const head =
    verdict.channel +
    ' → ' +
    verdict.capability +
    (verdict.requiresConfirmation ? '（需二次确认）' : '')
  const details = verdict.reasons
    .filter((reason) => reason.severity !== 'info')
    .map((reason) => reason.message)
  return details.length > 0 ? head + '：' + details.join('；') : head
}
