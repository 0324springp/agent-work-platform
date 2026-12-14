import { slashNormalizedKey } from './paths'

/**
 * live 会话与归档会话的配对判定。
 *
 * 判据（全部满足才算同一段对话）：
 * 1. 同一个 Agent
 * 2. 工作目录一致（Windows 下大小写与分隔符不敏感）
 * 3. live 会话的运行时间窗与归档会话的时间有重叠
 *
 * 不是百分百准确，但配合用户手动改绑足够好用。
 */
export function matchLiveToArchive(
  live: { agentId: string; cwd: string; startedAt: number | null; endedAt: number | null },
  archived: { agentId: string; cwd: string | null; startedAt: number; endedAt: number | null },
  toleranceMs = 5 * 60 * 1000
): boolean {
  if (live.agentId !== archived.agentId) return false
  const liveCwd = normalizeWorkspacePath(live.cwd)
  const archiveCwd = normalizeWorkspacePath(archived.cwd)
  if (!liveCwd || !archiveCwd || liveCwd !== archiveCwd) return false
  if (live.startedAt === null) return false

  const archiveStart = archived.startedAt
  const archiveEnd = archived.endedAt ?? archiveStart
  const liveEnd = live.endedAt ?? Date.now()

  // 两个时间窗有交集即认为对应
  return archiveStart <= liveEnd + toleranceMs && archiveEnd >= live.startedAt - toleranceMs
}

/**
 * 归一化工作目录路径，用于比较「是不是同一个目录」。
 *
 * 实现搬到 packages/core/src/paths.ts 了（与新的路径校验库同源），
 * 语义保持原样：只做分隔符归一 + 去一个末尾斜杠 + 小写，不解析 '..'。
 */
export function normalizeWorkspacePath(value: string | null): string | null {
  if (!value) return null
  return slashNormalizedKey(value)
}

/**
 * 会话「等待用户」信号检测。
 *
 * 两条互相独立的通道：
 *
 * 1. 授权确认特征（approval）：终端输出尾部出现各家 Agent 的授权提示模板。
 *    高置信度 —— 命中即代表 Agent 正在等用户拍板。
 * 2. 空闲启发式（idle）：进程存活但长时间没有任何输出。
 *    低置信度 —— 可能只是在跑长命令，因此只改状态、不主动打扰用户。
 *
 * 关键设计：只在「输出尾部」匹配。TUI 会反复重绘整屏，若在整段历史里搜索，
 * Agent 打印过的代码片段（例如含 "do you want to proceed" 的文档）会误触发。
 *
 * 这个模块是纯逻辑，不依赖 Electron，便于单测。
 */

/** 等待信号的类型 */
export type WaitingKind = 'approval' | 'idle'

export interface WaitingSignal {
  kind: WaitingKind
  /** 简短原因，直接显示在 UI 上 */
  reason: string
  /** 命中的原文片段（只有授权通道才有） */
  snippet?: string
}

/** 单条授权提示特征 */
export interface ApprovalPattern {
  /** 命中后展示给用户的原因 */
  label: string
  pattern: RegExp
}

/**
 * 各家 CLI Agent 的授权确认提示模板。
 *
 * 覆盖 Claude Code / Codex / Gemini CLI / Copilot CLI / pi 等常见措辞，
 * 以及中文提示。宁可多命中也不要漏 —— 漏了用户就收不到通知。
 */
export const APPROVAL_PATTERNS: ApprovalPattern[] = [
  {
    label: '需要确认',
    pattern:
      /\b(?:do you want to|would you like to)\s+(?:proceed|continue|apply|run|allow|make|execute|create|write|delete)\b/i
  },
  {
    label: '需要授权',
    pattern:
      /\ballow\s+(?:this|the|me\s+to|codex|gemini|claude|copilot|agent|ai|command|tool|action|file|script)\b/i
  },
  {
    label: '需要授权',
    pattern: /\b(?:permission|access)\s+(?:is\s+)?(?:required|requested|needed)\b/i
  },
  {
    label: '需要确认',
    pattern: /\bpress\s+enter\s+to\s+(?:continue|confirm|approve)\b/i
  },
  {
    label: '需要确认',
    pattern: /\[[\s]*(?:y\/n|yes\/no)[\s]*\]/i
  },
  {
    label: '需要确认',
    pattern: /\(\s*(?:y\/n|yes\/no)\s*\)/i
  },
  {
    label: '需要确认',
    pattern: /^[\s>*❯]*(?:\d+[.)]\s*)?(?:Yes|Yes,\s*(?:allow|proceed|approve|continue))\s*$/im
  },
  {
    label: '需要确认',
    pattern: /^[\s>*❯]*(?:\d+[.)]\s*)?(?:Allow|Approve|Accept)[^\n]{0,40}\?\s*$/im
  },
  {
    label: '需要确认',
    pattern: /是否(?:允许|继续|确认|执行|创建|修改|删除)/
  },
  {
    label: '需要确认',
    pattern: /(?:需要|请)(?:您的)?(?:确认|授权|批准|许可)/
  },
  {
    label: '需要确认',
    pattern: /[✅❓]\s*是否/
  }
]

/** 去掉 ANSI 控制序列与不可见字符，留下可读文本 */
export function stripAnsi(input: string): string {
  return input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

/** 在一段文本里找授权提示；找到返回命中的整行与原因 */
export function matchApproval(text: string): { label: string; snippet: string } | null {
  if (!text) return null
  for (const entry of APPROVAL_PATTERNS) {
    const match = entry.pattern.exec(text)
    if (!match) continue
    const start = match.index
    const lineStart = Math.max(text.lastIndexOf('\n', start - 1) + 1, start - 120)
    const newlineAt = text.indexOf('\n', start)
    const lineEnd = newlineAt === -1 ? text.length : newlineAt
    const snippet = text.slice(lineStart, lineEnd).trim()
    return { label: entry.label, snippet: snippet || match[0] }
  }
  return null
}

export interface WaitingDetectorOptions {
  /** 空闲多久算「等待输入」（毫秒） */
  idleThresholdMs: number
  /** 启动后的宽限期：Agent 冷启动期间不判定空闲 */
  warmupMs: number
  /** 保留的输出缓冲上限（字符） */
  maxBuffer: number
  /** 只在输出尾部这么多字符内匹配授权提示 */
  tailWindow: number
  /**
   * 授权等待后，要看到多少「实质内容」才认为 Agent 又往下走了。
   * TUI 在等待期间会持续转圈 / 重绘，这些不算实质输出，
   * 否则等待状态会被转圈动画冲掉。
   */
  resumeThreshold: number
}

export const DEFAULT_WAITING_OPTIONS: WaitingDetectorOptions = {
  idleThresholdMs: 90_000,
  warmupMs: 20_000,
  maxBuffer: 16_000,
  tailWindow: 600,
  resumeThreshold: 32
}

/**
 * 统计「实质内容」的字符数：只算 ASCII 可打印字符与中文，
 * 光标控制序列、转圈字符（Braille）、制表符都不算。
 */
export function countVisible(text: string): number {
  let count = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x20 && code <= 0x7e) count += 1
    else if (code >= 0x4e00 && code <= 0x9fff) count += 1
  }
  return count
}

/**
 * 单个会话的等待状态机。
 *
 * 状态迁移：
 *   running --(尾部出现授权提示)--> waiting(approval)
 *   running --(长时间无输出)--> waiting(idle)
 *   waiting --(尾部不再有授权提示 / 用户输入)--> running
 */
export class WaitingDetector {
  private options: WaitingDetectorOptions
  private buffer = ''
  private startedAt = 0
  private lastOutputAt = 0
  private waiting = false
  private kind: WaitingKind | null = null
  private reason: string | null = null
  private since = 0
  /** 进入等待之后累计到的「实质内容」字符数 */
  private visibleSinceWait = 0

  constructor(options: Partial<WaitingDetectorOptions> = {}) {
    this.options = { ...DEFAULT_WAITING_OPTIONS, ...options }
  }

  /** 会话启动，重置全部状态 */
  start(now: number): void {
    this.buffer = ''
    this.startedAt = now
    this.lastOutputAt = now
    this.waiting = false
    this.kind = null
    this.reason = null
    this.since = 0
  }

  /** 进程结束，清空状态 */
  stop(): void {
    this.waiting = false
    this.kind = null
    this.reason = null
    this.buffer = ''
  }

  /** 喂入一段终端输出；返回 true 表示等待状态发生了变化 */
  push(chunk: string, now: number): boolean {
    this.lastOutputAt = now
    const text = stripAnsi(chunk)
    if (!text.trim()) return false
    const visible = countVisible(text)

    this.buffer = (this.buffer + text).slice(-this.options.maxBuffer)
    const tail = this.buffer.slice(-this.options.tailWindow)
    const hit = matchApproval(tail)

    if (hit) {
      if (this.waiting && this.kind === 'approval') {
        // 同一段提示被 TUI 反复重绘，只刷新原因，不重复上报
        this.reason = hit.label
        return false
      }
      this.buffer = ''
      this.waiting = true
      this.kind = 'approval'
      this.reason = hit.label
      this.since = now
      this.visibleSinceWait = 0
      return true
    }

    if (!this.waiting) return false

    if (this.kind === 'idle') {
      // 一旦又有输出就说明 Agent 重新开始干活了
      if (visible > 0) {
        this.clearWaiting()
        return true
      }
      return false
    }

    // 授权等待：TUI 可能在等待期间持续转圈 / 重绘，
    // 只有当 Agent 真的往下走了（可见内容明显增多）才算恢复。
    this.visibleSinceWait += visible
    if (this.visibleSinceWait >= this.options.resumeThreshold) {
      this.clearWaiting()
      return true
    }
    return false
  }

  /**
   * 心跳：判断是否空闲超时。
   * 返回 true 表示进入了等待状态。
   */
  tick(now: number): boolean {
    if (this.waiting) return false
    if (now - this.startedAt < this.options.warmupMs) return false
    if (now - this.lastOutputAt < this.options.idleThresholdMs) return false
    this.waiting = true
    this.kind = 'idle'
    this.reason = '长时间无输出'
    this.since = now
    return true
  }

  /** 用户主动输入：说明 Agent 已经得到回应，回到运行态 */
  notifyUserInput(): void {
    if (this.waiting) this.clearWaiting()
    this.lastOutputAt = Date.now()
  }

  private clearWaiting(): void {
    this.waiting = false
    this.kind = null
    this.reason = null
  }

  get isWaiting(): boolean {
    return this.waiting
  }

  get waitingKind(): WaitingKind | null {
    return this.kind
  }

  get waitingReason(): string | null {
    return this.reason
  }

  get waitingSince(): number {
    return this.since
  }
}
