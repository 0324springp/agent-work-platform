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

interface DshLine {
  type?: string
  id?: string
  time?: number
  createdAt?: number
  cwd?: string
  data?: Record<string, any>
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (!item || typeof item !== 'object') return ''
      const block = item as Record<string, unknown>
      return typeof block.text === 'string' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

/**
 * deepseekHarness v4 会话：`session.v4.jsonl.zstd`，可能是多帧 zstd。
 * 解压后每行一个事件，type 使用 `user/message`、`assistant/message`、`tool/call` 这类斜杠命名。
 */
export const dshParser: SessionParser = {
  id: 'dsh',
  agentId: 'dsh',

  sniff({ text, sourcePath }) {
    if (!sourcePath.toLowerCase().endsWith('.zstd') && !sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as DshLine & { version?: number }
      if (line.type === 'session' && line.version === 4) return 1
      if (line.type === 'session') return sourcePath.toLowerCase().endsWith('.zstd') ? 0.9 : 0.7
    } catch {
      return 0
    }
    return 0
  },

  parse({ text, agentId, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    let cwd: string | null = null
    let sourceId: string | null = null
    let model: string | null = null
    let inputTokens = 0
    let outputTokens = 0
    let firstUserText: string | null = null
    let title: string | null = null
    let startedAt: number | null = null
    let lastTs = Date.now()
    let endedAt: number | null = null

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
      let line: DshLine
      try {
        line = JSON.parse(raw) as DshLine
      } catch {
        onIssue?.({
          kind: 'malformed-line',
          line: index + 1,
          message: '这一行不是合法 JSON，已跳过'
        })
        continue
      }
      const ts = toTimestamp(line.time) ?? toTimestamp(line.createdAt) ?? lastTs
      lastTs = ts
      if (startedAt === null) startedAt = toTimestamp(line.createdAt) ?? ts
      const data = line.data ?? {}

      switch (line.type) {
        case 'session': {
          const header = line as DshLine & { version?: number }
          if (!sourceId && typeof header.id === 'string') sourceId = header.id
          if (typeof header.cwd === 'string') cwd = header.cwd
          const createdAt = toTimestamp(header.createdAt)
          if (createdAt) startedAt = createdAt
          break
        }
        case 'session/title':
          if (typeof data.title === 'string') title = data.title
          break
        case 'user/message': {
          // source.kind 不是 user 的是运行时上下文 / 技能目录 / 审批策略等内部注入，
          // 只归档真正的用户输入，避免 transcript 被系统提示淹没
          const sourceKind = data.source?.kind
          if (typeof sourceKind === 'string' && sourceKind !== 'user') break
          const value = cleanText(textFromContent(data.content))
          if (value) {
            push(ts, 'message', 'user', value)
            if (!firstUserText) firstUserText = value
          }
          break
        }
        case 'assistant/message': {
          const message = data.message ?? {}
          if (typeof message.source?.model === 'string') model = message.source.model
          for (const block of Array.isArray(message.content) ? message.content : []) {
            if (!block || typeof block !== 'object') continue
            if (block.type === 'reasoning') {
              const value = cleanText(block.text)
              if (value) push(ts, 'reasoning', 'assistant', value)
            } else if (block.type === 'text') {
              const value = cleanText(block.text)
              if (value) push(ts, 'message', 'assistant', value)
            }
          }
          if (data.usage) {
            inputTokens += Number(data.usage.inputTokens) || 0
            outputTokens += Number(data.usage.outputTokens) || 0
          }
          break
        }
        case 'tool/call': {
          const args = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {}, null, 2)
          push(ts, 'tool_call', 'assistant', cleanText(args), {
            toolName: typeof data.name === 'string' ? data.name : 'tool',
            payloadRaw: data.arguments
          })
          break
        }
        case 'tool/result': {
          const value = cleanText(textFromContent(data.message?.content))
          push(ts, 'tool_result', 'tool', value, {
            toolName: typeof data.name === 'string' ? data.name : undefined
          })
          const meta = data.meta
          if (meta && typeof meta.path === 'string') {
            const operation = typeof meta.operation === 'string' ? meta.operation : 'modify'
            push(ts, 'file_edit', 'tool', `${operation}: ${meta.path}`, {
              payloadRaw: meta
            })
          }
          break
        }
        case 'turn/end':
          endedAt = ts
          break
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
      title: makeTitle([title, firstUserText], `deepseekHarness · ${new Date(start).toLocaleString()}`),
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
