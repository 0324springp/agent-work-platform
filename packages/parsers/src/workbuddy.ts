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

interface WorkbuddyLine {
  type?: string
  role?: string
  timestamp?: number
  sessionId?: string
  cwd?: string
  name?: string
  arguments?: string
  callId?: string
  content?: Array<Record<string, any>> | string
  rawContent?: Array<Record<string, any>>
  output?: { type?: string; text?: string }
  providerData?: Record<string, any>
  aiTitle?: string
  message?: Record<string, any>
}

/** 从 WorkBuddy 注入的 system-reminder 里抠出真正的用户问题 */
function extractUserText(text: string): string {
  const match = /<user_query>([\s\S]*?)<\/user_query>/i.exec(text)
  if (match?.[1]?.trim()) return match[1].trim()
  const trimmed = text.trim()
  if (
    trimmed.startsWith('<system-reminder') ||
    trimmed.startsWith('<task-notification') ||
    trimmed.startsWith('<cb_summary') ||
    trimmed.startsWith('<local-command') ||
    trimmed.includes('[SYSTEM NOTIFICATION')
  ) {
    return ''
  }
  return trimmed
}

/**
 * WorkBuddy 会话 JSONL（~/.workbuddy/projects/<workspace>/<session>.jsonl）。
 * 事件类型：message / reasoning / function_call / function_call_result / ai-title。
 */
export const workbuddyParser: SessionParser = {
  id: 'workbuddy',
  agentId: 'workbuddy',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const head = text.slice(0, 4000)
    if (head.includes('"type":"session-meta"') || head.includes('"type":"function_call_result"')) {
      return 0.9
    }
    return 0
  },

  parse({ text, agentId, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    let sourceId: string | null = null
    let cwd: string | null = null
    let model: string | null = null
    let title: string | null = null
    let firstUserText: string | null = null
    let startedAt: number | null = null
    let endedAt: number | null = null
    let lastTs = Date.now()
    let inputTokens = 0
    let outputTokens = 0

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
      let line: WorkbuddyLine
      try {
        line = JSON.parse(raw) as WorkbuddyLine
      } catch {
        onIssue?.({
          kind: 'malformed-line',
          line: index + 1,
          message: '这一行不是合法 JSON，已跳过'
        })
        continue
      }
      const ts = toTimestamp(line.timestamp) ?? lastTs
      lastTs = ts
      if (startedAt === null) startedAt = ts
      endedAt = ts
      if (!sourceId && typeof line.sessionId === 'string') sourceId = line.sessionId
      if (!cwd && typeof line.cwd === 'string') cwd = line.cwd
      if (line.providerData?.model) model = String(line.providerData.model)

      switch (line.type) {
        case 'ai-title':
          if (line.aiTitle) title = line.aiTitle
          break
        case 'message': {
          const role = line.role === 'user' || line.role === 'assistant' ? line.role : null
          if (!role) break
          const blocks = Array.isArray(line.content) ? line.content : []
          const combined = blocks
            .map((block) =>
              typeof block.text === 'string'
                ? block.text
                : typeof block.content === 'string'
                  ? block.content
                  : ''
            )
            .filter(Boolean)
            .join('\n')
          if (role === 'user') {
            const value = cleanText(extractUserText(combined))
            if (value) {
              push(ts, 'message', 'user', value)
              if (!firstUserText) firstUserText = value
            }
          } else {
            const value = cleanText(combined)
            if (value) push(ts, 'message', 'assistant', value)
            const usage = line.providerData?.rawUsage
            if (usage) {
              inputTokens += Number(usage.prompt_tokens) || 0
              outputTokens += Number(usage.completion_tokens) || 0
            }
          }
          break
        }
        case 'reasoning': {
          const blocks = Array.isArray(line.rawContent) ? line.rawContent : []
          const value = cleanText(
            blocks
              .map((block) =>
                typeof block.text === 'string'
                  ? block.text
                  : typeof block.thinking === 'string'
                    ? block.thinking
                    : ''
              )
              .filter(Boolean)
              .join('\n')
          )
          if (value) push(ts, 'reasoning', 'assistant', value)
          break
        }
        case 'function_call': {
          const args =
            typeof line.arguments === 'string'
              ? line.arguments
              : JSON.stringify(line.arguments ?? {}, null, 2)
          push(ts, 'tool_call', 'assistant', cleanText(args), {
            toolName: line.name ?? 'tool',
            payloadRaw: line.arguments
          })
          break
        }
        case 'function_call_result': {
          const value = cleanText(line.output?.text ?? '')
          push(ts, 'tool_result', 'tool', value, { toolName: line.name })
          break
        }
        default:
          break
      }
    }

    if (!events.length && !sourceId) return null
    resequence(events)
    const start = startedAt ?? events[0]?.ts ?? lastTs
    return {
      sourceId,
      agentId,
      title: makeTitle([title, firstUserText], `WorkBuddy · ${new Date(start).toLocaleString()}`),
      cwd,
      startedAt: start,
      endedAt: endedAt ?? (events.length ? events[events.length - 1].ts : start),
      model,
      inputTokens,
      outputTokens,
      cost: null,
      messageCount: countMessages(events),
      events
    } satisfies ParsedSession
  }
}
