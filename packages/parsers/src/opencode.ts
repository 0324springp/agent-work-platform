/**
 * OpenCode 的会话解析（SQLite 来源）。
 *
 * OpenCode 不落 JSONL，而是把会话写在本地库里（~/.local/share/opencode/opencode.db），
 * 主进程那边是「特例」。本模块把「行 → 统一事件」这段纯逻辑从主进程搬到这里，
 * 好处有三个：
 *   1. 与其他 9 类 Agent 共用同一套失败边界；
 *   2. 可以被测试直接调用（不需要 better-sqlite3，也不需要建库）；
 *   3. 单条消息 / 单个会话的失败只影响那一条，不影响整个库。
 */

import {
  cleanText,
  resequence,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession
} from './types'

export interface OpenCodeSessionRow {
  id: string
  directory: string | null
  title: string | null
  model: string | null
  cost: number | null
  tokens_input: number | null
  tokens_output: number | null
  time_created: number
  time_updated: number
}

export interface OpenCodeMessageRow {
  type: string
  seq: number
  time_created: number
  data: string
}

/** 会话行里 model 存的是 JSON 文本 */
export function parseOpenCodeModel(raw: string | null): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { id?: string; providerID?: string }
    if (!parsed.id) return null
    return parsed.providerID ? `${parsed.providerID}/${parsed.id}` : parsed.id
  } catch {
    return null
  }
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) {
    if (typeof content === 'string') return content
    return ''
  }
  return content
    .map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item === 'object' && typeof (item as { text?: string }).text === 'string') {
        return (item as { text: string }).text
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

interface OpenCodeToolState {
  status?: string
  input?: Record<string, unknown>
  content?: Array<{ type?: string; text?: string }>
  error?: string
}

const FILE_EDIT_TOOLS = ['write', 'edit', 'patch', 'multiedit']

export interface OpenCodeCollectResult {
  events: ParsedEvent[]
  messageCount: number
}

/** 消息行 → 统一事件。坏 JSON 的消息直接跳过，不影响其它消息。 */
export function collectOpenCodeEvents(
  messages: OpenCodeMessageRow[],
  onIssue?: (issue: { line: number | null; message: string }) => void
): OpenCodeCollectResult {
  const events: ParsedEvent[] = []
  let seq = 0
  let messageCount = 0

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
    const ts = Number(message.time_created) || Date.now()

    if (message.type === 'user') {
      const text = cleanText(data.text)
      if (text) {
        push(ts, 'message', 'user', text)
        messageCount += 1
      }
      return
    }

    if (message.type !== 'assistant') return
    const content = Array.isArray(data.content) ? data.content : []
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      const block = item as Record<string, unknown>
      const blockType = block.type
      if (blockType === 'reasoning') {
        const text = cleanText(block.text)
        if (text) {
          push(ts, 'reasoning', 'assistant', text)
          messageCount += 1
        }
      } else if (blockType === 'text') {
        const text = cleanText(block.text)
        if (text) {
          push(ts, 'message', 'assistant', text)
          messageCount += 1
        }
      } else if (blockType === 'tool') {
        const tool = block as { name?: string; state?: OpenCodeToolState }
        const input = JSON.stringify(tool.state?.input ?? {}, null, 2)
        push(ts, 'tool_call', 'assistant', cleanText(input), tool.name, tool.state?.input)
        const output =
          cleanText(contentText(tool.state?.content)) || cleanText(tool.state?.error ?? '')
        push(ts, 'tool_result', 'tool', output, tool.name)
        if (tool.name && FILE_EDIT_TOOLS.includes(tool.name)) {
          const path = tool.state?.input?.filePath ?? tool.state?.input?.path
          if (typeof path === 'string') {
            push(ts, 'file_edit', 'tool', `${tool.name}: ${path}`, tool.name, tool.state?.input)
          }
        }
      }
    }
  })

  return { events, messageCount }
}

/** 一个会话（行 + 消息）→ 统一会话；没有内容时返回 null（跳过，不算失败） */
export function parseOpenCodeSession(
  session: OpenCodeSessionRow,
  messages: OpenCodeMessageRow[],
  onIssue?: (issue: { line: number | null; message: string }) => void
): ParsedSession | null {
  const { events, messageCount } = collectOpenCodeEvents(messages, onIssue)
  if (events.length === 0) return null
  resequence(events)
  return {
    sourceId: session.id,
    agentId: 'opencode',
    title: session.title?.trim() || `OpenCode · ${new Date(session.time_created).toLocaleString()}`,
    cwd: session.directory || null,
    startedAt: session.time_created,
    endedAt: session.time_updated,
    model: parseOpenCodeModel(session.model),
    inputTokens: session.tokens_input || 0,
    outputTokens: session.tokens_output || 0,
    cost: session.cost ?? null,
    messageCount,
    events
  }
}
