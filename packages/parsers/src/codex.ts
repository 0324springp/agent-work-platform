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

interface CodexLine {
  timestamp?: string
  type?: string
  payload?: Record<string, any>
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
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

export interface CodexRolloutParserOptions {
  id: string
  agentId: string
  fallbackLabel: string
  /** 默认只认未压缩的 .jsonl；ChatGPT GUI 额外接受 .jsonl.zst（解压后文本仍走同一解析） */
  acceptPath?: (sourcePath: string) => boolean
}

/**
 * Codex rollout JSONL：
 * - `session_meta` 提供 cwd / session id
 * - `event_msg` 提供 user_message / agent_message / agent_reasoning / token_count
 * - `response_item` 提供 function_call / function_call_output（message 与 event_msg 重复，跳过）
 *
 * Codex CLI / IDE / ChatGPT 桌面端 Codex 模式共用同一落盘格式；
 * 抽成工厂，供 codex 与 chatgpt-gui 两个注册项复用。
 */
export function createCodexRolloutParser(options: CodexRolloutParserOptions): SessionParser {
  const acceptPath =
    options.acceptPath ?? ((sourcePath: string) => sourcePath.toLowerCase().endsWith('.jsonl'))
  return {
  id: options.id,
  agentId: options.agentId,

  sniff({ text, sourcePath }) {
    if (!acceptPath(sourcePath)) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as CodexLine
      if (line.type === 'session_meta') return 1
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
      let line: CodexLine
      try {
        line = JSON.parse(raw) as CodexLine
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
      const payload = line.payload ?? {}

      if (line.type === 'session_meta') {
        cwd = typeof payload.cwd === 'string' ? payload.cwd : cwd
        sourceId =
          (typeof payload.id === 'string' && payload.id) ||
          (typeof payload.session_id === 'string' ? payload.session_id : null)
        startedAt = toTimestamp(payload.timestamp) ?? startedAt
        continue
      }

      if (line.type === 'turn_context') {
        if (typeof payload.model === 'string') model = payload.model
        if (!cwd && typeof payload.cwd === 'string') cwd = payload.cwd
        continue
      }

      if (line.type === 'event_msg') {
        const eventType = payload.type as string | undefined
        if (eventType === 'user_message') {
          const value = cleanText(payload.message)
          if (value) {
            push(ts, 'message', 'user', value)
            if (!firstUserText) firstUserText = value
          }
        } else if (eventType === 'agent_message') {
          const value = cleanText(payload.message)
          if (value) push(ts, 'message', 'assistant', value)
        } else if (eventType === 'agent_reasoning') {
          const value = cleanText(payload.text)
          if (value) push(ts, 'reasoning', 'assistant', value)
        } else if (eventType === 'token_count') {
          const total = payload.info?.total_token_usage
          if (total) {
            inputTokens = Math.max(inputTokens, Number(total.input_tokens) || 0)
            outputTokens = Math.max(outputTokens, Number(total.output_tokens) || 0)
          }
        } else if (eventType === 'task_complete') {
          endedAt =
            toTimestamp(payload.completed_at) ??
            toTimestamp(payload.completed_at_ms) ??
            ts
        }
        continue
      }

      if (line.type !== 'response_item') continue
      const itemType = payload.type as string | undefined
      if (itemType === 'function_call' || itemType === 'custom_tool_call') {
        const args =
          typeof payload.arguments === 'string'
            ? payload.arguments
            : typeof payload.input === 'string'
              ? payload.input
              : JSON.stringify(payload.input ?? {}, null, 2)
        push(ts, 'tool_call', 'assistant', cleanText(args), {
          toolName: typeof payload.name === 'string' ? payload.name : 'tool',
          payloadRaw: payload.arguments ?? payload.input
        })
      } else if (
        itemType === 'function_call_output' ||
        itemType === 'custom_tool_call_output'
      ) {
        const output =
          typeof payload.output === 'string' ? payload.output : contentText(payload.output)
        push(ts, 'tool_result', 'tool', cleanText(output), {
          toolName: typeof payload.name === 'string' ? payload.name : undefined
        })
      }
    }

    if (!events.length && !sourceId) return null
    resequence(events)
    const start = startedAt ?? events[0]?.ts ?? lastTs
    const end = endedAt ?? (events.length ? events[events.length - 1].ts : start)
    return {
      sourceId,
      agentId,
      title: makeTitle([firstUserText], `${options.fallbackLabel} · ${new Date(start).toLocaleString()}`),
      cwd,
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

export const codexParser: SessionParser = createCodexRolloutParser({
  id: 'codex',
  agentId: 'codex',
  fallbackLabel: 'Codex'
})
