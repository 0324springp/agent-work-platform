/**
 * ZCode 的会话解析（SQLite 来源）。
 *
 * 结构接近 OpenCode：session / message / part 三张表。
 * 与 OpenCode 一样，这里只放「行 → 统一事件」的纯逻辑，数据库访问留在主进程。
 */

import {
  cleanText,
  resequence,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession
} from './types'

export interface ZCodeSessionRow {
  id: string
  directory: string | null
  title: string | null
  time_created: number
  time_updated: number
}

export interface ZCodeMessageRow {
  id: string
  sequence: number
  time_created: number
  data: string
}

export interface ZCodePartRow {
  message_id: string
  sequence: number
  time_created: number
  data: string
}

export interface ZCodeUsage {
  input: number
  output: number
  cost: number
}

interface ZCodePartData {
  type?: string
  text?: string
  synthetic?: boolean
  visibility?: string
  tool?: string
  callID?: string
  state?: {
    status?: string
    input?: Record<string, unknown>
    output?: unknown
    error?: unknown
  }
  time?: { start?: number; end?: number }
  [key: string]: unknown
}

const FILE_EDIT_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'patch',
  'apply_patch',
  'create_file',
  'str_replace'
])

function inputText(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  try {
    return cleanText(JSON.stringify(input, null, 2))
  } catch {
    return ''
  }
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return cleanText(value)
  if (Array.isArray(value)) {
    return cleanText(
      value
        .map((item) => {
          if (typeof item === 'string') return item
          if (item && typeof item === 'object') {
            const text = (item as { text?: unknown }).text
            if (typeof text === 'string') return text
          }
          return ''
        })
        .filter(Boolean)
        .join('\n')
    )
  }
  return ''
}

function messageTime(data: Record<string, unknown>, fallback: number): number {
  const time = data.time as { created?: number } | undefined
  return Number(time?.created) || fallback
}

function isHiddenMessage(data: Record<string, unknown>): boolean {
  if (data.synthetic === true) return true
  const semantics = data.semantics as Record<string, unknown> | undefined
  if (semantics?.transcriptVisibility === 'hidden') return true
  if (semantics?.uiVisibility === 'hidden') return true
  return false
}

function parseModel(data: Record<string, unknown>): string | null {
  const provider = typeof data.providerId === 'string' ? data.providerId : null
  const model = typeof data.modelId === 'string' ? data.modelId : null
  if (!model) return null
  return provider ? `${provider}/${model}` : model
}

export interface ZCodeCollectResult {
  events: ParsedEvent[]
  messageCount: number
  model: string | null
}

/** 消息行 + 分片行 → 统一事件。坏 JSON 的消息 / 分片直接跳过。 */
export function collectZCodeEvents(
  messages: ZCodeMessageRow[],
  partsOf: (messageId: string) => ZCodePartRow[],
  onIssue?: (issue: { line: number | null; message: string }) => void
): ZCodeCollectResult {
  const events: ParsedEvent[] = []
  let seq = 0
  let messageCount = 0
  let model: string | null = null

  const push = (
    ts: number,
    type: ParsedEvent['type'],
    role: ParsedRole | undefined,
    text: string,
    toolName?: string,
    payloadRaw?: unknown
  ): void => {
    if (!text.trim() && type !== 'tool_call') return
    seq += 1
    events.push({ seq, ts, type, role, text, toolName, payloadRaw })
  }

  messages.forEach((message, index) => {
    let data: Record<string, unknown>
    try {
      data = JSON.parse(message.data) as Record<string, unknown>
    } catch {
      onIssue?.({ line: index + 1, message: '消息 data 不是合法 JSON，已跳过' })
      return
    }
    if (isHiddenMessage(data)) return

    const role = data.role
    if (role !== 'user' && role !== 'assistant') return
    if (role === 'assistant' && !model) model = parseModel(data)

    const ts = messageTime(data, Number(message.time_created) || Date.now())
    const parts = partsOf(message.id)

    if (role === 'user') {
      const text = parts
        .filter((part) => {
          try {
            const partData = JSON.parse(part.data) as ZCodePartData
            if (partData.type !== 'text') return false
            if (partData.synthetic === true) return false
            if (partData.visibility === 'model-only') return false
            return true
          } catch {
            return false
          }
        })
        .map((part) => cleanText((JSON.parse(part.data) as ZCodePartData).text))
        .filter(Boolean)
        .join('\n\n')
      if (text) {
        push(ts, 'message', 'user', text)
        messageCount += 1
      }
      return
    }

    for (const part of parts) {
      let partData: ZCodePartData
      try {
        partData = JSON.parse(part.data) as ZCodePartData
      } catch {
        onIssue?.({ line: index + 1, message: '分片 data 不是合法 JSON，已跳过' })
        continue
      }
      const partTs = Number(partData.time?.start) || Number(part.time_created) || ts

      if (partData.type === 'reasoning') {
        if (partData.synthetic === true) continue
        const text = cleanText(partData.text)
        if (text) {
          push(partTs, 'reasoning', 'assistant', text)
          messageCount += 1
        }
      } else if (partData.type === 'text') {
        if (partData.synthetic === true) continue
        if (partData.visibility === 'model-only') continue
        const text = cleanText(partData.text)
        if (text) {
          push(partTs, 'message', 'assistant', text)
          messageCount += 1
        }
      } else if (partData.type === 'tool') {
        const tool = partData.tool ?? 'tool'
        const input = partData.state?.input
        push(partTs, 'tool_call', 'assistant', inputText(input), tool, input)
        const output = outputText(partData.state?.output) || outputText(partData.state?.error)
        push(partTs, 'tool_result', 'tool', output, tool)
        if (FILE_EDIT_TOOLS.has(tool.toLowerCase()) && input) {
          const path = input.file_path ?? input.filePath ?? input.path ?? input.target_file
          if (typeof path === 'string') {
            push(partTs, 'file_edit', 'tool', `${tool}: ${path}`, tool, input)
          }
        }
      }
    }
  })

  return { events, messageCount, model }
}

/** 一个会话 → 统一会话；没有内容时返回 null（跳过，不算失败） */
export function parseZCodeSession(
  session: ZCodeSessionRow,
  messages: ZCodeMessageRow[],
  partsOf: (messageId: string) => ZCodePartRow[],
  usage?: ZCodeUsage | null,
  onIssue?: (issue: { line: number | null; message: string }) => void
): ParsedSession | null {
  const { events, messageCount, model } = collectZCodeEvents(messages, partsOf, onIssue)
  if (events.length === 0) return null
  resequence(events)
  return {
    sourceId: session.id,
    agentId: 'zcode',
    title: session.title?.trim() || `ZCode · ${new Date(session.time_created).toLocaleString()}`,
    cwd: session.directory || null,
    startedAt: session.time_created,
    endedAt: session.time_updated,
    model,
    inputTokens: usage?.input ?? 0,
    outputTokens: usage?.output ?? 0,
    cost: usage?.cost ?? 0,
    messageCount,
    events
  }
}
