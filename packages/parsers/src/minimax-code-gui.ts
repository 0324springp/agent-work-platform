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

import type { EventType } from '@awp/core'
import {
  cleanText,
  countMessages,
  createEventSink,
  makeTitle,
  resequence,
  toTimestamp,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession,
  type SessionParser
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

/** 运行时注入的合成用户消息不是用户本人发言（SQLite 行与 JSONL 两种来源同一口径） */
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

/* ------------------------------------------------------------------ */
/* 来源二：会话日志 JSONL（%USERPROFILE%/.minimax/v2/sessions 各层目录下的 messages.jsonl） */
/* ------------------------------------------------------------------ */

interface MiniMaxJsonlBlock {
  type?: string
  text?: string
  thinking?: string
  name?: string
  arguments?: unknown
}

interface MiniMaxJsonlUsage {
  input?: number
  output?: number
  cost?: { total?: number }
}

interface MiniMaxJsonlMessage {
  role?: string
  content?: unknown
  timestamp?: number | string
  model?: string
  usage?: MiniMaxJsonlUsage
  toolCallId?: string
  toolName?: string
  customType?: string
  display?: boolean
}

interface MiniMaxJsonlLine {
  message_id?: string
  turn_id?: string
  message?: MiniMaxJsonlMessage
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** 路径段 HH-MM-SS-mmm-session_<base64url(sessionId)> 解码出稳定 session id */
function decodeSessionPath(sourcePath: string): string | null {
  const normalized = sourcePath.replace(/\\/g, '/')
  const match = normalized.match(/session_([A-Za-z0-9_-]+)/)
  if (!match?.[1]) return null
  try {
    const base64 = match[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const decoded = atob(padded)
    return /^mvs_[A-Za-z0-9_-]+$/.test(decoded) ? decoded : null
  } catch {
    return null
  }
}

/**
 * MiniMax Code 会话日志（~/.minimax/v2/sessions/YYYY/MM/DD/<dir>/messages.jsonl）。
 *
 * 这份 JSONL 是 MiniMax Code 桌面端与 CLI 共用的会话落盘格式，原先由已下线的
 * minimax-code 条目读取；条目移除后由 MiniMax Code GUI 条目接管（parser id：
 * minimax-code-gui-jsonl），归档里的 agentId 同样是 minimax-code-gui。
 *
 * - user：content 里是文本块；框架注入的提醒/后台任务消息跳过
 * - assistant：thinking / text / toolCall 块，usage 带 input/output 与 cost.total
 * - toolResult：工具返回内容；custom 是内部记录（session_identity_reminder 可补 sourceId）
 * - compactionSummary 只做上下文压缩记录，不进主时间线
 *
 * 归属：会话只要有 messages.jsonl，就以这份 JSONL 为准（事件更全：工具结果、思考、
 * 用量与成本都在这里）；SQLite 侧同一个会话会跳过，不会出现两份归档。
 */
export const minimaxCodeGuiJsonlParser: SessionParser = {
  id: 'minimax-code-gui-jsonl',
  agentId: 'minimax-code-gui',

  sniff({ text, sourcePath }) {
    if (!sourcePath.toLowerCase().endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as MiniMaxJsonlLine
      const message = line.message
      if (
        message &&
        typeof message === 'object' &&
        typeof message.role === 'string' &&
        (typeof line.message_id === 'string' || typeof line.turn_id === 'string')
      ) {
        return 1
      }
    } catch {
      return 0
    }
    return 0
  },

  parse({ text, agentId, sourcePath, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    let sourceId = decodeSessionPath(sourcePath)
    let model: string | null = null
    let cost: number | null = null
    let inputTokens = 0
    let outputTokens = 0
    let firstUserText: string | null = null
    let startedAt: number | null = null
    let endedAt: number | null = null
    let lastTs = Date.now()

    const push = (
      ts: number,
      type: EventType,
      role: ParsedRole | undefined,
      content: string,
      extra?: { toolName?: string; payloadRaw?: unknown }
    ): void => {
      if (!content.trim() && type !== 'tool_call') return
      sink.push({ seq: 0, ts, type, role, text: content, ...extra })
    }

    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index]
      if (!raw.trim()) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        onIssue?.({
          kind: 'malformed-line',
          line: index + 1,
          message: '这一行不是合法 JSON，已跳过'
        })
        continue
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        onIssue?.({
          kind: 'invalid-structure',
          line: index + 1,
          message: '这一行不是 JSON 对象，已跳过'
        })
        continue
      }
      const line = parsed as MiniMaxJsonlLine
      const message = line.message
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        onIssue?.({
          kind: 'invalid-structure',
          line: index + 1,
          message: 'message 字段缺失或不是对象，已跳过'
        })
        continue
      }
      const stamp = toTimestamp(message.timestamp)
      const ts = stamp ?? lastTs
      lastTs = ts
      if (stamp !== null) {
        if (startedAt === null) startedAt = stamp
        endedAt = stamp
      }

      switch (message.role) {
        case 'user': {
          const value = cleanText(contentText(message.content))
          if (!value || isSyntheticUser(value)) break
          push(ts, 'message', 'user', value)
          if (!firstUserText) firstUserText = value
          break
        }

        case 'assistant': {
          if (typeof message.model === 'string' && message.model.trim()) {
            model = message.model.trim()
          }
          const usage = message.usage
          if (usage) {
            inputTokens += numberOrZero(usage.input)
            outputTokens += numberOrZero(usage.output)
            const total = usage.cost?.total
            if (typeof total === 'number' && Number.isFinite(total)) {
              cost = (cost ?? 0) + total
            }
          }
          const content = message.content
          if (typeof content === 'string') {
            const value = cleanText(content)
            if (value) push(ts, 'message', 'assistant', value)
            break
          }
          if (!Array.isArray(content)) break
          for (const item of content) {
            if (!item || typeof item !== 'object') continue
            const block = item as MiniMaxJsonlBlock
            if (block.type === 'thinking') {
              const value = cleanText(block.thinking ?? block.text)
              if (value) push(ts, 'reasoning', 'assistant', value)
            } else if (block.type === 'text') {
              const value = cleanText(block.text)
              if (value) push(ts, 'message', 'assistant', value)
            } else if (block.type === 'toolCall' || block.type === 'tool_call') {
              const name =
                typeof block.name === 'string' && block.name.trim()
                  ? block.name.trim()
                  : 'tool'
              push(ts, 'tool_call', 'assistant', cleanText(argsText(block.arguments)), {
                toolName: name,
                payloadRaw: block.arguments
              })
            }
          }
          break
        }

        case 'toolResult': {
          const value = cleanText(contentText(message.content))
          if (!value) break
          push(ts, 'tool_result', 'tool', value, {
            toolName: typeof message.toolName === 'string' ? message.toolName : undefined
          })
          break
        }

        case 'custom': {
          if (!sourceId && message.customType === 'session_identity_reminder') {
            const textValue = contentText(message.content)
            const match = textValue.match(/mvs_[A-Za-z0-9_-]+/)
            if (match?.[0]) sourceId = match[0]
          }
          break
        }

        default:
          break
      }
    }

    if (!events.length && !sourceId) return null
    resequence(events)
    const start = startedAt ?? events[0]?.ts ?? lastTs
    const end = endedAt ?? (events.length ? events[events.length - 1].ts : start)
    return {
      sourceId,
      agentId,
      title: makeTitle(
        [firstUserText],
        'MiniMax Code GUI · ' + new Date(start).toLocaleString()
      ),
      cwd: null,
      startedAt: start,
      endedAt: end,
      model,
      inputTokens,
      outputTokens,
      cost,
      messageCount: countMessages(events),
      events
    } satisfies ParsedSession
  }
}
