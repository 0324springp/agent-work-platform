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

interface CopilotEvent {
  type?: string
  id?: string
  parentId?: string
  timestamp?: string
  data?: Record<string, any>
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text ? text : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 工具调用参数在不同版本里字段名不统一 */
function toolArgsOf(request: Record<string, any>): unknown {
  return request.arguments ?? request.input ?? request.parameters ?? request.args
}

function toolNameOf(request: Record<string, any>): string {
  return asString(request.toolName) ?? asString(request.name) ?? asString(request.tool) ?? 'tool'
}

/**
 * GitHub Copilot CLI 事件流（~/.copilot/session-state/<sessionId>/events.jsonl）：
 * - session.start 带 sessionId / 工作区 / 起始时间
 * - user.message / assistant.message 是正文，assistant.message 里还挂 toolRequests
 * - session.usage_record 记 token 用量
 */
export const copilotParser: SessionParser = {
  id: 'copilot',
  agentId: 'copilot',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const event = JSON.parse(first) as CopilotEvent
      if (event.type === 'session.start') return 1
      if (typeof event.type === 'string' && event.type.startsWith('session.')) return 0.6
    } catch {
      return 0
    }
    return 0
  },

  parse({ text, agentId, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    let sourceId: string | null = null
    let cwd: string | null = null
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
      let event: CopilotEvent
      try {
        event = JSON.parse(raw) as CopilotEvent
      } catch {
        onIssue?.({
          kind: 'malformed-line',
          line: index + 1,
          message: '这一行不是合法 JSON，已跳过'
        })
        continue
      }
      const stamp = toTimestamp(event.timestamp)
      const ts = stamp ?? lastTs
      lastTs = ts
      if (stamp !== null) {
        if (startedAt === null) startedAt = stamp
        endedAt = stamp
      }
      const data = event.data ?? {}

      switch (event.type) {
        case 'session.start': {
          if (!sourceId) sourceId = asString(data.sessionId)
          const context = (data.context ?? {}) as Record<string, any>
          cwd = asString(context.cwd) ?? asString(context.gitRoot) ?? cwd
          const start = toTimestamp(data.startTime)
          if (start !== null && startedAt === null) startedAt = start
          break
        }

        case 'session.model_change': {
          const next = asString(data.newModel)
          // "auto" 是路由模式名，不是真实模型
          if (next && next !== 'auto') model = next
          break
        }

        case 'session.auto_mode_resolved': {
          const chosen = asString(data.chosenModel)
          if (chosen) model = chosen
          break
        }

        case 'user.message': {
          const content = asString(data.content)
          if (!content) break
          const value = cleanText(content)
          push(ts, 'message', 'user', value)
          if (!firstUserText) firstUserText = value
          break
        }

        case 'system.message': {
          // 系统提示词不进归档
          break
        }

        case 'assistant.message': {
          const phase = asString(data.phase)
          const content = asString(data.content)
          if (content && phase !== 'tool_result') {
            push(ts, 'message', 'assistant', cleanText(content))
          }
          const requests = Array.isArray(data.toolRequests) ? data.toolRequests : []
          for (const item of requests) {
            if (!item || typeof item !== 'object') continue
            const request = item as Record<string, any>
            const args = toolArgsOf(request)
            const text =
              typeof args === 'string' ? args : JSON.stringify(args ?? {}, null, 2)
            push(ts, 'tool_call', 'assistant', cleanText(text), {
              toolName: toolNameOf(request),
              payloadRaw: args
            })
          }
          const messageModel = asString(data.model)
          if (messageModel) model = messageModel
          break
        }

        case 'session.usage_record': {
          const usage = (data.usage ?? {}) as Record<string, any>
          inputTokens += asNumber(usage.inputTokens) ?? 0
          outputTokens += asNumber(usage.outputTokens) ?? 0
          const usageModel = asString(usage.model)
          if (usageModel) model = usageModel
          break
        }

        case 'assistant.turn_end':
        case 'session.shutdown': {
          endedAt = ts
          break
        }

        case 'abort': {
          push(ts, 'error', 'system', '会话被中断（abort）')
          break
        }

        default: {
          // 未见过的类型：只有带工具名且语义明确的才按工具事件收，
          // 其余（instruction.update / session.info 等）忽略
          const name = asString(data.toolName) ?? asString(data.name) ?? asString(data.tool)
          if (!name || typeof event.type !== 'string') break
          if (event.type.includes('result')) {
            const content = asString(data.content) ?? asString(data.output)
            if (content) push(ts, 'tool_result', 'tool', cleanText(content), { toolName: name })
          } else if (event.type.includes('call') || event.type.includes('request')) {
            const args = toolArgsOf(data)
            const text = typeof args === 'string' ? args : JSON.stringify(args ?? {}, null, 2)
            push(ts, 'tool_call', 'assistant', cleanText(text), {
              toolName: name,
              payloadRaw: args
            })
          }
          break
        }
      }
    }

    if (!events.length && !sourceId) return null
    resequence(events)
    const start = startedAt ?? events[0]?.ts ?? lastTs
    const end = endedAt ?? (events.length ? events[events.length - 1].ts : start)
    return {
      sourceId,
      agentId,
      title: makeTitle([firstUserText], `Copilot CLI · ${new Date(start).toLocaleString()}`),
      cwd,
      startedAt: start,
      endedAt: end,
      model,
      inputTokens,
      outputTokens,
      // Copilot 的计费是 premium request / AI credit，不折算成美元
      cost: null,
      messageCount: countMessages(events),
      events
    } satisfies ParsedSession
  }
}
