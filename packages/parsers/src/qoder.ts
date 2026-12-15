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

interface QoderLine {
  type?: string
  uuid?: string
  timestamp?: string | number
  sessionId?: string
  cwd?: string
  model?: string
  lastPrompt?: string
  directories?: string[]
  message?: {
    role?: string
    content?: string | Array<Record<string, any>>
    model?: string
    usage?: Record<string, any>
  }
  humanInput?: { text?: string }
}

function userText(line: QoderLine): string {
  if (typeof line.humanInput?.text === 'string') return line.humanInput.text
  const content = line.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => String(block.text))
    .join('\n')
}

function toolResultText(block: Record<string, any>): string {
  const content = block.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        typeof item === 'string'
          ? item
          : typeof item?.text === 'string'
            ? item.text
            : JSON.stringify(item)
      )
      .join('\n')
  }
  if (content !== undefined) {
    try {
      return JSON.stringify(content)
    } catch {
      return ''
    }
  }
  return ''
}

/**
 * Qoder 会话 JSONL（~/.qoder-cn/projects/<workspace>/<session>.jsonl）。
 * 结构接近 Claude Code：user / assistant / tool_use / tool_result。
 */
export const qoderParser: SessionParser = {
  id: 'qoder',
  agentId: 'qoder',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as QoderLine
      if (line.type === 'workspace-directories' || line.type === 'runtime-config') return 1
    } catch {
      return 0
    }
    return 0
  },

  parse({ text, agentId, sourcePath, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    // 子代理文件与主会话共享 sessionId，必须用文件名区分，否则会互相覆盖
    const subagentMatch = /[\\/]subagents[\\/]([^\\/]+)\.jsonl$/i.exec(sourcePath)
    const subagentKey = subagentMatch?.[1] ?? null
    let sourceId: string | null = null
    let cwd: string | null = null
    let model: string | null = null
    let titleCandidate: string | null = null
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
      let line: QoderLine
      try {
        line = JSON.parse(raw) as QoderLine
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

      switch (line.type) {
        case 'workspace-directories':
          if (!cwd && Array.isArray(line.directories) && line.directories[0]) {
            cwd = line.directories[0]
          }
          break
        case 'runtime-config':
          if (line.model) model = line.model
          break
        case 'last-prompt':
          if (!titleCandidate && line.lastPrompt) titleCandidate = line.lastPrompt
          break
        case 'user': {
          const content = line.message?.content
          const blocks = Array.isArray(content) ? content : []
          if (blocks.some((block) => block.type === 'tool_result')) {
            for (const block of blocks) {
              if (block.type !== 'tool_result') continue
              push(ts, 'tool_result', 'tool', cleanText(toolResultText(block)), {
                toolName: typeof block.name === 'string' ? block.name : undefined
              })
            }
            break
          }
          const value = cleanText(userText(line))
          if (value && !value.startsWith('<')) {
            push(ts, 'message', 'user', value)
            if (!firstUserText) firstUserText = value
          }
          break
        }
        case 'assistant': {
          const message = line.message
          if (message?.model) model = message.model
          if (message?.usage) {
            inputTokens += Number(message.usage.input_tokens) || 0
            outputTokens += Number(message.usage.output_tokens) || 0
          }
          for (const block of Array.isArray(message?.content) ? message.content : []) {
            if (block.type === 'thinking') {
              const value = cleanText(block.thinking)
              if (value) push(ts, 'reasoning', 'assistant', value)
            } else if (block.type === 'text') {
              const value = cleanText(block.text)
              if (value) push(ts, 'message', 'assistant', value)
            } else if (block.type === 'tool_use') {
              const args = JSON.stringify(block.input ?? {}, null, 2)
              push(ts, 'tool_call', 'assistant', cleanText(args), {
                toolName: typeof block.name === 'string' ? block.name : 'tool',
                payloadRaw: block.input
              })
            }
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
    const fallback = `${subagentKey ? 'Qoder 子代理' : 'Qoder'} · ${new Date(start).toLocaleString()}`
    return {
      sourceId: sourceId && subagentKey ? `${sourceId}:${subagentKey}` : sourceId,
      agentId,
      title: makeTitle([firstUserText, titleCandidate], fallback),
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
