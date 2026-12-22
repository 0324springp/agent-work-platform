/**
 * MiniMax Code 桌面端（GUI）的会话解析（SQLite 来源）。
 *
 * 本机实测：~/.minimax/v2/sqlite/runtime-state.sqlite
 *   · local_runtime_sessions：会话元数据（session_id / title / workspace_dir / created_at_ms / ...）
 *   · local_runtime_message_rows：每条消息一行（role / created_at_ms / data_json）
 *   · local_runtime_token_usage：按请求记录的 model / input_tokens / output_tokens / cost_usd
 *
 * data_json 字段按本机样本反推：
 *   · role=user：msg_content
 *   · role=assistant：msg_content、thinking_content、tool_calls[{ tool_name, tool_call_id, tool_call_args }]
 *     （tool_call_args 是 JSON 字符串；本机样本里没有独立的工具结果行）
 *   · role=null（subagent-lifecycle 等内部事件）：跳过
 *
 * 与 ZCode 一样，这里只放「行 → 统一事件」的纯逻辑，数据库访问留在主进程。
 */

import {
  cleanText,
  countMessages,
  makeTitle,
  resequence,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession
} from './types'

export interface MiniMaxGuiSessionRow {
  session_id: string
  title?: string | null
  workspace_dir?: string | null
  created_at_ms?: number | null
  updated_at_ms?: number | null
  session_kind?: string | null
  session_type?: string | null
  visibility?: string | null
  archived?: number | null
  history_relative_dir?: string | null
}

export interface MiniMaxGuiMessageRow {
  id: number
  session_id: string
  msg_id?: string | null
  role: string | null
  created_at_ms?: number | null
  data_json: string
  source?: string | null
}

export interface MiniMaxGuiUsage {
  model: string | null
  inputTokens: number
  outputTokens: number
  cost: number | null
}

export interface MiniMaxGuiIssue {
  line: number | null
  message: string
}

export interface MiniMaxGuiParseOptions {
  onIssue?: (issue: MiniMaxGuiIssue) => void
  /** 单个会话的事件数上限（内存护栏） */
  maxEvents?: number
}

/** 运行时注入的合成用户消息不是用户本人发言（与 minimax-code JSONL 解析器同一口径） */
const SYNTHETIC_USER_PREFIXES = [
  'PTC is enabled for this turn',
  '<background-task-finished>',
  '<system-reminder>',
  '<environment_details>',
  '<session_context>',
  '<turn_aborted>',
  '<local-command'
]

function isSyntheticUser(text: string): boolean {
  const trimmed = text.trimStart()
  return SYNTHETIC_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? undefined
  const text = raw.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return raw
  }
}

function argsText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (!item || typeof item !== 'object') return ''
      const block = item as { text?: unknown }
      return typeof block.text === 'string' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

/** 消息行 → 统一事件；坏 data_json 的行跳过并上报，不影响其它行。 */
export function parseMiniMaxGuiSession(
  session: MiniMaxGuiSessionRow,
  messages: MiniMaxGuiMessageRow[],
  usage?: MiniMaxGuiUsage | null,
  options: MiniMaxGuiParseOptions = {}
): ParsedSession | null {
  const { onIssue, maxEvents } = options
  const events: ParsedEvent[] = []
  let capped = false
  let lastTs = Number(session.created_at_ms) || Date.now()
  let startedAt: number | null = null
  let endedAt: number | null = null
  let firstUserText: string | null = null

  const push = (
    ts: number,
    type: ParsedEvent['type'],
    role: ParsedRole | undefined,
    text: string,
    extra?: { toolName?: string; payloadRaw?: unknown }
  ): void => {
    if (!text.trim() && type !== 'tool_call') return
    if (maxEvents !== undefined && events.length >= maxEvents) {
      if (!capped) {
        capped = true
        onIssue?.({
          line: null,
          message: `事件数达到上限 ${maxEvents}，后续事件被丢弃`
        })
      }
      return
    }
    events.push({ seq: 0, ts, type, role, text, ...extra })
  }

  messages.forEach((row, index) => {
    let data: Record<string, unknown>
    try {
      const parsed = JSON.parse(row.data_json) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not object')
      }
      data = parsed as Record<string, unknown>
    } catch {
      onIssue?.({ line: index + 1, message: '消息 data_json 不是合法 JSON，已跳过' })
      return
    }

    const role =
      row.role ?? (typeof data.role === 'string' ? (data.role as string) : null)
    if (role !== 'user' && role !== 'assistant') return

    const stamp = Number(data.timestamp) || Number(row.created_at_ms) || null
    const ts = stamp ?? lastTs
    if (stamp !== null) {
      if (startedAt === null) startedAt = stamp
      endedAt = stamp
      lastTs = stamp
    }

    if (role === 'user') {
      const text = cleanText(contentText(data.msg_content))
      if (!text || isSyntheticUser(text)) return
      push(ts, 'message', 'user', text)
      if (!firstUserText) firstUserText = text
      return
    }

    const thinking = cleanText(data.thinking_content)
    if (thinking) push(ts, 'reasoning', 'assistant', thinking)

    const content = cleanText(contentText(data.msg_content))
    if (content) push(ts, 'message', 'assistant', content)

    const calls = data.tool_calls
    if (Array.isArray(calls)) {
      for (const item of calls) {
        if (!item || typeof item !== 'object') continue
        const call = item as Record<string, unknown>
        const name =
          typeof call.tool_name === 'string' && call.tool_name.trim()
            ? call.tool_name.trim()
            : 'tool'
        const payloadRaw = parseArgs(call.tool_call_args)
        push(ts, 'tool_call', 'assistant', cleanText(argsText(payloadRaw)), {
          toolName: name,
          payloadRaw
        })
      }
    }
  })

  if (events.length === 0) return null
  resequence(events)

  const start =
    Number(session.created_at_ms) || startedAt || events[0]?.ts || lastTs
  const end =
    Number(session.updated_at_ms) ||
    endedAt ||
    events[events.length - 1]?.ts ||
    start
  const sourceId = session.session_id?.trim() || null
  const sessionTitle =
    typeof session.title === 'string' && session.title.trim()
      ? session.title.trim()
      : null

  return {
    sourceId,
    agentId: 'minimax-code-gui',
    title:
      sessionTitle ||
      makeTitle(
        [firstUserText],
        'MiniMax Code GUI · ' + new Date(start).toLocaleString()
      ),
    cwd: session.workspace_dir?.trim() || null,
    startedAt: start,
    endedAt: end,
    model: usage?.model ?? null,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cost: usage?.cost ?? null,
    messageCount: countMessages(events),
    events
  }
}
