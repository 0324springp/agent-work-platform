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

export interface ParseInput {
  text: string
  sourcePath: string
  agentId: string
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

/** 给事件补上递增 seq；解析器只负责内容 */
export function resequence(events: ParsedEvent[]): ParsedEvent[] {
  for (let i = 0; i < events.length; i += 1) events[i].seq = i + 1
  return events
}
