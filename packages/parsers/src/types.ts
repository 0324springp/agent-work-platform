import type { EventType } from '@awp/core'

export type ParsedRole = 'user' | 'assistant' | 'system' | 'tool'

/** 归一化后的单条事件，尚未落库 */
export interface ParsedEvent {
  seq: number
  ts: number
  type: EventType
  role?: ParsedRole
  text: string
  toolName?: string
  payloadRaw?: unknown
}

export interface ParsedSession {
  /** 稳定 ID（来自源文件内部的 session id；缺失时由调用方按路径生成） */
  sourceId: string | null
  agentId: string
  title: string
  cwd: string | null
  startedAt: number
  endedAt: number | null
  model: string | null
  inputTokens: number
  outputTokens: number
  cost: number | null
  messageCount: number
  events: ParsedEvent[]
}

/**
 * 解析过程中的结构化问题。
 *
 * 解析器只负责「哪一行有问题」，归纳与上报由边界层（safe.ts）统一做。
 * line 从 1 起；文件级问题用 null。
 */
export interface ParserIssue {
  kind: 'malformed-line' | 'invalid-structure' | 'event-cap'
  line: number | null
  message: string
}

export interface ParseInput {
  text: string
  sourcePath: string
  agentId: string
  /** 可选：把「哪一行解析不了」报给边界层（由 safe.ts 注入） */
  onIssue?: (issue: ParserIssue) => void
  /** 可选：单个会话的事件数上限（由 safe.ts 注入） */
  maxEvents?: number
}

/** 会话文件 → 统一事件。嗅探器只负责判断格式归属。 */
export interface SessionParser {
  id: string
  agentId: string
  /** 0 = 不是我的格式，1 = 确定 */
  sniff(input: Pick<ParseInput, 'text' | 'sourcePath'>): number
  parse(input: ParseInput): ParsedSession | null
}

/** 去掉 ANSI / 回车 / 空字节，并把过长的工具输出截断 */
export const ANSI = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g

export function cleanText(input: unknown, max = 32_000): string {
  if (typeof input !== 'string') return ''
  const text = input.replace(ANSI, '').replace(/\u0000/g, '').replace(/\r\n/g, '\n')
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text
}

export function oneLine(input: string, max = 80): string {
  const text = cleanText(input, 2000).replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function toTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? value * 1000 : value
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

export function makeTitle(candidates: Array<string | null | undefined>, fallback: string): string {
  for (const candidate of candidates) {
    if (!candidate) continue
    const text = oneLine(candidate, 60)
    if (text) return text
  }
  return fallback
}

export function countMessages(events: ParsedEvent[]): number {
  return events.filter((event) => event.type === 'message' || event.type === 'reasoning').length
}

/**
 * 事件收集器：统一做「空内容过滤」之外的公共约束。
 *
 * 事件数上限是解析期的内存护栏——单文件最多产出的事件数有界，
 * 畸形文件（几十万行重复内容）才不会把内存吃穿。
 */
export function createEventSink(options: {
  maxEvents?: number
  onIssue?: (issue: ParserIssue) => void
}): { events: ParsedEvent[]; push: (event: ParsedEvent) => void } {
  const events: ParsedEvent[] = []
  let capped = false
  return {
    events,
    push(event: ParsedEvent): void {
      const max = options.maxEvents
      if (max !== undefined && max >= 0 && events.length >= max) {
        if (!capped) {
          capped = true
          options.onIssue?.({
            kind: 'event-cap',
            line: null,
            message: `事件数达到上限 ${max}，后续事件被丢弃`
          })
        }
        return
      }
      events.push(event)
    }
  }
}

/** 工具调用参数等原始载荷入库前的统一序列化（截断到 20 KB） */
export function toRawPayload(value: unknown): string | null {
  if (value === undefined || value === null) return null
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text
  } catch {
    return null
  }
}

/** 给事件补上递增 seq；解析器只负责内容 */
export function resequence(events: ParsedEvent[]): ParsedEvent[] {
  for (let i = 0; i < events.length; i += 1) events[i].seq = i + 1
  return events
}
