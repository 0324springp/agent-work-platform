import type { EventType } from '@awp/core'
import {
  cleanText,
  countMessages,
  createEventSink,
  makeTitle,
  resequence,
  toTimestamp,
  type ParsedSession,
  type ParsedRole,
  type SessionParser
} from './types'

interface MiniMaxBlock {
  type?: string
  text?: string
  thinking?: string
  name?: string
  arguments?: unknown
}

interface MiniMaxUsage {
  input?: number
  output?: number
  cost?: { total?: number }
}

interface MiniMaxMessage {
  role?: string
  content?: unknown
  timestamp?: number | string
  model?: string
  usage?: MiniMaxUsage
  toolCallId?: string
  toolName?: string
  customType?: string
  display?: boolean
}

interface MiniMaxLine {
  message_id?: string
  turn_id?: string
  message?: MiniMaxMessage
}

/** 运行时注入的合成用户消息不是用户本人发言 */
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

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (!item || typeof item !== 'object') return ''
      const block = item as MiniMaxBlock
      return typeof block.text === 'string' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

function argsText(args: unknown): string {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args ?? {}, null, 2)
  } catch {
    return ''
  }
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
 * MiniMax Code v2 会话（~/.minimax/v2/sessions/YYYY/MM/DD/<dir>/messages.jsonl）：
 * - user：content 里是文本块；框架注入的提醒/后台任务消息跳过
 * - assistant：thinking / text / toolCall 块，usage 带 input/output 与 cost.total
 * - toolResult：工具返回内容；custom 是内部记录（session_identity_reminder 可补 sourceId）
 * - compactionSummary 只做上下文压缩记录，不进主时间线
 */
export const minimaxCodeParser: SessionParser = {
  id: 'minimax-code',
  agentId: 'minimax-code',

  sniff({ text, sourcePath }) {
    if (!sourcePath.toLowerCase().endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as MiniMaxLine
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
      const line = parsed as MiniMaxLine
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
            const block = item as MiniMaxBlock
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
        'MiniMax Code · ' + new Date(start).toLocaleString()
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
