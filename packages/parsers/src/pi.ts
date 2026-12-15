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

interface PiContent {
  type?: string
  text?: string
  thinking?: string
  name?: string
  arguments?: unknown
}

interface PiMessage {
  role?: string
  content?: PiContent[] | string
  model?: string
  toolName?: string
  usage?: {
    input?: number
    output?: number
    totalTokens?: number
    cost?: { total?: number }
  }
}

interface PiLine {
  type?: string
  id?: string
  timestamp?: string
  cwd?: string
  modelId?: string
  message?: PiMessage
}

function roleOf(role: string | undefined): ParsedRole | null {
  if (role === 'user' || role === 'assistant' || role === 'system' || role === 'toolResult') {
    return role === 'toolResult' ? 'tool' : role
  }
  return null
}

/**
 * pi 的 JSONL：首行 `type=session` 给 cwd / id，
 * 其余主要是 `type=message`，message.content 里混排 thinking / text / toolCall。
 */
export const piParser: SessionParser = {
  id: 'pi',
  agentId: 'pi',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as PiLine
      if (line.type === 'session' && typeof line.cwd === 'string') return 1
      if (line.type === 'session') return 0.8
    } catch {
      return 0
    }
    return 0
  },

  parse({ text, agentId, onIssue, maxEvents }) {
    const lines = text.split(/\r?\n/)
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    let header: PiLine | null = null
    let model: string | null = null
    let inputTokens = 0
    let outputTokens = 0
    let cost: number | null = null
    let firstUserText: string | null = null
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

    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index]
      if (!raw.trim()) continue
      let line: PiLine
      try {
        line = JSON.parse(raw) as PiLine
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

      if (line.type === 'session' && !header) {
        header = line
        continue
      }
      if (line.type === 'model_change') {
        if (line.modelId) model = line.modelId
        continue
      }
      if (line.type !== 'message') continue

      const message = line.message
      if (!message) continue
      const role = roleOf(message.role)
      if (!role) continue

      if (message.model) model = message.model
      if (message.usage) {
        inputTokens += message.usage.input ?? 0
        outputTokens += message.usage.output ?? 0
        cost = (cost ?? 0) + (message.usage.cost?.total ?? 0)
      }

      const content = message.content
      if (typeof content === 'string') {
        const textValue = cleanText(content)
        if (role === 'tool') push(ts, 'tool_result', 'tool', textValue, { toolName: message.toolName })
        else if (role !== 'system') push(ts, 'message', role, textValue)
        if (role === 'user' && !firstUserText) firstUserText = textValue
        continue
      }
      if (!Array.isArray(content)) continue

      if (role === 'tool') {
        const resultText = content
          .map((block) => cleanText(block.text))
          .filter(Boolean)
          .join('\n')
        push(ts, 'tool_result', 'tool', resultText, { toolName: message.toolName })
        continue
      }

      for (const block of content) {
        if (block.type === 'thinking') {
          const reasoning = cleanText(block.thinking)
          if (reasoning) push(ts, 'reasoning', role, reasoning)
        } else if (block.type === 'text') {
          const value = cleanText(block.text)
          if (!value || role === 'system') continue
          push(ts, 'message', role, value)
          if (role === 'user' && !firstUserText) firstUserText = value
        } else if (block.type === 'toolCall') {
          const args =
            typeof block.arguments === 'string'
              ? block.arguments
              : JSON.stringify(block.arguments ?? {}, null, 2)
          push(ts, 'tool_call', 'assistant', cleanText(args), {
            toolName: block.name ?? 'tool',
            payloadRaw: block.arguments
          })
        }
      }
    }

    if (!events.length && !header) return null
    resequence(events)
    const startedAt = header?.timestamp ? (toTimestamp(header.timestamp) ?? lastTs) : (events[0]?.ts ?? lastTs)
    const endedAt = events.length > 0 ? events[events.length - 1].ts : startedAt
    const fallback = `pi · ${new Date(startedAt).toLocaleString()}`
    const title = makeTitle([firstUserText], fallback)

    return {
      sourceId: header?.id ?? null,
      agentId,
      title,
      cwd: header?.cwd ?? null,
      startedAt,
      endedAt,
      model,
      inputTokens,
      outputTokens,
      cost,
      messageCount: countMessages(events),
      events
    } satisfies ParsedSession
  }
}
