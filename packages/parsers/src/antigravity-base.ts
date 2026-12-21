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

export interface AntigravityLine {
  step_index?: number
  source?: string
  type?: string
  status?: string
  created_at?: string
  content?: string
  thinking?: string
  tool_calls?: unknown
  model?: string
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  error?: unknown
}

export interface AntigravityParserOptions {
  id: string
  agentId: string
  fallbackLabel: string
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** Antigravity 的用户正文包在 <USER_REQUEST> 里，其余是注入元数据 */
function extractUserRequest(input: string): string {
  const out: string[] = []
  const re = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(input)) !== null) {
    if (match[1]?.trim()) out.push(match[1])
  }
  if (out.length > 0) return out.join('\n').trim()
  return input
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .replace(/<\/?USER_REQUEST>/g, '')
    .trim()
}

function argsText(args: unknown): string {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args ?? {}, null, 2)
  } catch {
    return ''
  }
}

function errorText(error: unknown, fallback: unknown): string {
  if (typeof error === 'string') return error
  if (error !== undefined && error !== null) {
    try {
      const serialized = JSON.stringify(error)
      if (serialized) return serialized
    } catch {
      /* 忽略无法序列化的错误对象 */
    }
  }
  return typeof fallback === 'string' ? fallback : ''
}

/** 会话 id 在路径的 brain/<conversation-id>/ 段里；转录内容本身不重复写 id */
function sourceIdFromPath(sourcePath: string): string | null {
  const normalized = sourcePath.replace(/\\/g, '/')
  const match = normalized.match(/(?:^|\/)brain\/([^/]+)(?:\/|$)/i)
  const id = match?.[1]?.trim()
  return id && id !== '.system_generated' ? id : null
}

/**
 * Antigravity CLI 转录 JSONL（~/.gemini/antigravity-cli）：
 * - USER_INPUT：用户正文在 <USER_REQUEST> 内，ADDITIONAL_METADATA / USER_SETTINGS_CHANGE 是注入内容
 * - PLANNER_RESPONSE：thinking / content / tool_calls 以及每次请求的 tokens
 * - GENERIC：工具执行结果（含 Created At / Completed At）；SYSTEM_MESSAGE 忽略
 * - transcript_full.jsonl 是完整版，transcript.jsonl 可能截断（manifest 只扫描完整版）
 *
 * GUI 的 conversations/*.db 是 SQLite+protobuf，走独立的 antigravity-gui 行解析器。
 */
export function createAntigravityParser(options: AntigravityParserOptions): SessionParser {
  return {
    id: options.id,
    agentId: options.agentId,

    sniff({ text, sourcePath }) {
      if (!sourcePath.toLowerCase().endsWith('.jsonl')) return 0
      const first = text.split(/\r?\n/, 1)[0]?.trim()
      if (!first) return 0
      try {
        const line = JSON.parse(first) as AntigravityLine
        if (
          typeof line.type === 'string' &&
          typeof line.source === 'string' &&
          (typeof line.step_index === 'number' || typeof line.created_at === 'string')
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
      let sourceId = sourceIdFromPath(sourcePath)
      let model: string | null = null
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
        const line = parsed as AntigravityLine
        const stamp = toTimestamp(line.created_at)
        const ts = stamp ?? lastTs
        lastTs = ts
        if (stamp !== null) {
          if (startedAt === null) startedAt = stamp
          endedAt = stamp
        }

        if (line.type === 'USER_INPUT') {
          const content = typeof line.content === 'string' ? line.content : ''
          const value = cleanText(extractUserRequest(content))
          if (value) {
            push(ts, 'message', 'user', value)
            if (!firstUserText) firstUserText = value
          }
          continue
        }

        if (line.type === 'PLANNER_RESPONSE') {
          if (typeof line.model === 'string' && line.model.trim()) model = line.model.trim()
          inputTokens += numberOrZero(line.input_tokens) + numberOrZero(line.cache_read_tokens)
          outputTokens += numberOrZero(line.output_tokens)
          const thinking = cleanText(line.thinking)
          if (thinking) push(ts, 'reasoning', 'assistant', thinking)
          const content = cleanText(line.content)
          if (content) push(ts, 'message', 'assistant', content)
          const calls = Array.isArray(line.tool_calls) ? line.tool_calls : []
          for (const item of calls) {
            if (!item || typeof item !== 'object') continue
            const call = item as Record<string, unknown>
            const name =
              typeof call.name === 'string' && call.name.trim() ? call.name.trim() : 'tool'
            const args = call.args ?? call.arguments ?? call.input
            push(ts, 'tool_call', 'assistant', cleanText(argsText(args)), {
              toolName: name,
              payloadRaw: args
            })
          }
          continue
        }

        if (line.type === 'GENERIC') {
          const content = cleanText(line.content)
          if (content) push(ts, 'tool_result', 'tool', content)
          else if (line.error !== undefined) {
            const value = cleanText(errorText(line.error, null))
            if (value) push(ts, 'error', 'system', value)
          }
          continue
        }

        if (line.type === 'ERROR_MESSAGE') {
          const value = cleanText(errorText(line.error, line.content))
          if (value) push(ts, 'error', 'system', value)
          continue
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
          options.fallbackLabel + ' · ' + new Date(start).toLocaleString()
        ),
        cwd: null,
        startedAt: start,
        endedAt: end,
        model,
        inputTokens,
        outputTokens,
        cost: null,
        messageCount: countMessages(events),
        events
      } satisfies ParsedSession
    }
  }
}
