/**
 * Kimi Code CLI（kimi）的会话解析（JSONL 来源）。
 *
 * 本机实测：%USERPROFILE%/.kimi-code/sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl
 *   · wire.jsonl 是 Kimi 的 wire 协议日志，每行一个事件对象，靠 type 区分
 *   · 同目录的 state.json 存会话元数据（id / cwd / title / createdAt / updatedAt），
 *     但**消息正文只在 wire.jsonl**，所以归档只读这一个文件
 *   · 用户发言：context.append_message（role=user，message.id 就是 promptId）；
 *     turn.prompt 是同一条发言的另一份记录（input 文本块），只用来兜底标题
 *   · 助手输出：context.append_loop_event 的 content.part（part.type=text / think）
 *   · 工具调用：同一事件的 tool.call（toolCallId / name / argsRaw）
 *   · 工具结果：同一事件的 tool.result（result.output，字符串或内容块数组）
 *   · 框架注入的消息（origin.kind=injection，比如每天的日期提醒）不是用户发言，不进时间线
 *
 * 工作区路径来自 changeNotifier.snapshot 的 workspacePrimaryByWorkspace（slug → 绝对路径），
 * 会话 id 来自目录名（sessions/<slug>/<sessionId>/…）。
 */

import type { EventType } from '@awp/core'
import {
  cleanText,
  countMessages,
  createEventSink,
  makeTitle,
  resequence,
  toTimestamp,
  type ParsedRole,
  type ParsedSession,
  type SessionParser
} from './types'

interface KimiPart {
  type?: string
  text?: string
  think?: string
  id?: string
  name?: string
  arguments?: unknown
}

interface KimiUsage {
  inputOther?: number
  inputCacheCreation?: number
  inputCacheRead?: number
  output?: number
}

interface KimiLoopEvent {
  type?: string
  uuid?: string
  turnId?: string | number
  step?: number
  stepUuid?: string
  block?: number
  part?: KimiPart
  toolCallId?: string
  callIndex?: number
  name?: string
  args?: unknown
  argsRaw?: string
  result?: { output?: unknown; isError?: boolean; note?: string; durationMs?: number }
  model?: string
  provider?: string
  finishReason?: string
  usage?: KimiUsage
}

interface KimiMessage {
  role?: string
  content?: unknown
  toolCalls?: Array<{ id?: string; name?: string; arguments?: unknown }>
  toolCallId?: string
  id?: string
  origin?: { kind?: string; variant?: string }
}

interface KimiWireRecord {
  type?: string
  agentId?: string
  time?: number
  protocol_version?: string
  workspacePrimaryByWorkspace?: Record<string, string>
  input?: KimiPart[]
  origin?: { kind?: string }
  promptId?: string
  turnId?: string | number
  trigger?: string
  message?: KimiMessage
  event?: KimiLoopEvent
  replyModel?: { provider?: string; model?: string }
  modelSteps?: Array<{ model?: string; provider?: string }>
  modelAlias?: string
  model?: string
  usage?: KimiUsage
  usageScope?: string
}

/**
 * 能让嗅探器认领的 wire 记录类型。
 *
 * 只收 Kimi 特有的名字（turn.prompt / context.* / changeNotifier.* 等），
 * 避免和别的 Agent 抢同一种首行；首行是 metadata 时另有满分判定。
 */
const KIMI_RECORD_TYPES = new Set([
  'changeNotifier.snapshot',
  'context.append_loop_event',
  'context.append_message',
  'environment.set_binding',
  'permission.set_mode',
  'profile.bind',
  'turn.prompt'
])

/** 内容块数组 → 纯文本（只取 text 块，图片 / 音视频块没有正文） */
function partsText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((item) => {
      if (!item || typeof item !== 'object') return ''
      const part = item as KimiPart
      return part.type === 'text' && typeof part.text === 'string' ? part.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl → slug 与会话 id */
function parseKimiPath(sourcePath: string): { slug: string | null; sessionId: string | null } {
  const normalized = sourcePath.replace(/\\/g, '/')
  const match = normalized.match(/\/sessions\/([^/]+)\/([^/]+)\/agents\/main\/wire\.jsonl$/)
  if (!match) return { slug: null, sessionId: null }
  return { slug: match[1], sessionId: match[2] }
}

export const kimiCodeCliParser: SessionParser = {
  id: 'kimi-code-cli',
  agentId: 'kimi-code-cli',

  sniff({ text, sourcePath }) {
    if (!sourcePath.toLowerCase().endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as KimiWireRecord
      if (typeof line.type !== 'string') return 0
      // 本机样本的首行是 metadata（带 wire 协议版本）
      if (line.type === 'metadata' && typeof line.protocol_version === 'string') return 1
      if (KIMI_RECORD_TYPES.has(line.type)) return 0.8
      return 0
    } catch {
      return 0
    }
  },

  parse({ text, agentId, sourcePath, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    const { slug, sessionId } = parseKimiPath(sourcePath)

    /** 工作区 slug → 绝对路径 */
    let workspaces: Record<string, string> = {}
    /** 真正调用的模型（turn.ended.replyModel / step.end） */
    let resolvedModel: string | null = null
    /** 配置里的模型别名（config.update.modelAlias / usage.record.model） */
    let aliasModel: string | null = null
    let firstUserText: string | null = null
    let startedAt: number | null = null
    let endedAt: number | null = null
    let lastTs = Date.now()

    let inputTokens = 0
    let outputTokens = 0
    let stepInputTokens = 0
    let stepOutputTokens = 0
    let sawUsageRecord = false

    /** 工具调用 id → 工具名（工具结果回来时才知道是哪个工具） */
    const toolNames = new Map<string, string>()
    /** 已记过的工具调用 / 工具结果：wire 里同一件事可能写两遍 */
    const seenToolCalls = new Set<string>()
    const seenToolResults = new Set<string>()

    const push = (
      ts: number,
      type: EventType,
      role: ParsedRole | undefined,
      text: string,
      extra?: { toolName?: string; payloadRaw?: unknown }
    ): void => {
      if (!text.trim() && type !== 'tool_call') return
      sink.push({ seq: 0, ts, type, role, text, ...extra })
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
      const record = parsed as KimiWireRecord
      const stamp = toTimestamp(record.time)
      const ts = stamp ?? lastTs
      lastTs = ts
      if (stamp !== null) {
        if (startedAt === null) startedAt = stamp
        endedAt = stamp
      }

      switch (record.type) {
        case 'changeNotifier.snapshot': {
          const map = record.workspacePrimaryByWorkspace
          if (map && typeof map === 'object' && !Array.isArray(map)) {
            workspaces = { ...workspaces, ...map }
          }
          break
        }

        case 'turn.prompt': {
          // 用户发言另有一份 context.append_message 记录，这里只兜底标题
          const originKind = record.origin?.kind
          if (originKind && originKind !== 'user') break
          const text = cleanText(partsText(record.input))
          if (text && !firstUserText) firstUserText = text
          break
        }

        case 'context.append_message': {
          const message = record.message
          if (!message || typeof message !== 'object') break
          const originKind = message.origin?.kind
          // 注入消息（origin.kind=injection）不是用户发言
          if (originKind && originKind !== 'user') break

          if (message.role === 'user') {
            const text = cleanText(partsText(message.content))
            if (!text) break
            push(ts, 'message', 'user', text)
            if (!firstUserText) firstUserText = text
            break
          }

          if (message.role === 'assistant') {
            if (!Array.isArray(message.content)) break
            for (const item of message.content) {
              if (!item || typeof item !== 'object') continue
              const part = item as KimiPart
              if (part.type === 'text') {
                const text = cleanText(part.text ?? '')
                if (text) push(ts, 'message', 'assistant', text)
              } else if (part.type === 'think') {
                const text = cleanText(part.think ?? '')
                if (text) push(ts, 'reasoning', 'assistant', text)
              }
            }
            if (Array.isArray(message.toolCalls)) {
              for (const call of message.toolCalls) {
                if (!call || typeof call !== 'object') continue
                const callId = typeof call.id === 'string' ? call.id : null
                if (callId) {
                  if (seenToolCalls.has(callId)) continue
                  seenToolCalls.add(callId)
                }
                const name = typeof call.name === 'string' && call.name ? call.name : 'tool'
                if (callId) toolNames.set(callId, name)
                push(ts, 'tool_call', 'assistant', cleanText(argsText(call.arguments)), {
                  toolName: name,
                  payloadRaw: call.arguments
                })
              }
            }
            break
          }

          if (message.role === 'tool') {
            const callId = typeof message.toolCallId === 'string' ? message.toolCallId : null
            if (callId) {
              if (seenToolResults.has(callId)) break
              seenToolResults.add(callId)
            }
            const text = cleanText(partsText(message.content))
            if (!text) break
            push(ts, 'tool_result', 'tool', text, {
              toolName: callId ? toolNames.get(callId) : undefined
            })
            break
          }
          break
        }

        case 'context.append_loop_event': {
          const event = record.event
          if (!event || typeof event !== 'object') break
          switch (event.type) {
            case 'content.part': {
              const part = event.part
              if (!part || typeof part !== 'object') break
              if (part.type === 'text') {
                const text = cleanText(part.text ?? '')
                if (text) push(ts, 'message', 'assistant', text)
              } else if (part.type === 'think') {
                const text = cleanText(part.think ?? '')
                if (text) push(ts, 'reasoning', 'assistant', text)
              } else if (part.type === 'function') {
                const callId = typeof part.id === 'string' ? part.id : null
                if (callId) {
                  if (seenToolCalls.has(callId)) break
                  seenToolCalls.add(callId)
                }
                const name = typeof part.name === 'string' && part.name ? part.name : 'tool'
                if (callId) toolNames.set(callId, name)
                push(ts, 'tool_call', 'assistant', cleanText(argsText(part.arguments)), {
                  toolName: name,
                  payloadRaw: part.arguments
                })
              }
              break
            }
            case 'tool.call': {
              const callId = typeof event.toolCallId === 'string' ? event.toolCallId : null
              if (callId) {
                if (seenToolCalls.has(callId)) break
                seenToolCalls.add(callId)
              }
              const name = typeof event.name === 'string' && event.name ? event.name : 'tool'
              if (callId) toolNames.set(callId, name)
              const args = event.argsRaw ?? (event.args === undefined ? undefined : argsText(event.args))
              push(ts, 'tool_call', 'assistant', cleanText(args), {
                toolName: name,
                payloadRaw: event.args ?? event.argsRaw
              })
              break
            }
            case 'tool.result': {
              const callId = typeof event.toolCallId === 'string' ? event.toolCallId : null
              if (callId) {
                if (seenToolResults.has(callId)) break
                seenToolResults.add(callId)
              }
              const output = event.result?.output
              const text = cleanText(
                typeof output === 'string' ? output : partsText(output)
              )
              if (!text) break
              push(ts, 'tool_result', 'tool', text, {
                toolName: callId ? toolNames.get(callId) : undefined
              })
              break
            }
            case 'step.end': {
              if (typeof event.model === 'string' && event.model.trim()) {
                resolvedModel = event.model.trim()
              }
              const usage = event.usage
              if (usage) {
                stepInputTokens += usageOf(usage)
                stepOutputTokens += numberOrZero(usage.output)
              }
              break
            }
            default:
              break
          }
          break
        }

        case 'turn.ended': {
          const reply = record.replyModel?.model
          if (typeof reply === 'string' && reply.trim()) resolvedModel = reply.trim()
          else if (Array.isArray(record.modelSteps) && record.modelSteps.length > 0) {
            const last = record.modelSteps[record.modelSteps.length - 1]
            if (typeof last?.model === 'string' && last.model.trim()) {
              resolvedModel = last.model.trim()
            }
          }
          break
        }

        case 'config.update': {
          if (typeof record.modelAlias === 'string' && record.modelAlias.trim()) {
            aliasModel = record.modelAlias.trim()
          }
          break
        }

        case 'usage.record': {
          const usage = record.usage
          if (!usage) break
          sawUsageRecord = true
          if (typeof record.model === 'string' && record.model.trim()) {
            aliasModel = record.model.trim()
          }
          const input = usageOf(usage)
          const output = numberOrZero(usage.output)
          if (record.usageScope === 'session') {
            // 会话级用量是累计值，后来的覆盖先前的
            inputTokens = input
            outputTokens = output
          } else {
            // 回合级用量逐回合累加
            inputTokens += input
            outputTokens += output
          }
          break
        }

        default:
          break
      }
    }

    // usage.record 缺失时退回 step.end 的用量（两者同时存在会重复计数）
    if (!sawUsageRecord) {
      inputTokens = stepInputTokens
      outputTokens = stepOutputTokens
    }

    // 工作区：优先用目录 slug 对应的那条
    const cwd =
      (slug ? workspaces[slug] : undefined) ??
      Object.values(workspaces)[0] ??
      null

    if (!events.length && !sessionId) return null
    resequence(events)
    const start = startedAt ?? events[0]?.ts ?? lastTs
    const end = endedAt ?? (events.length ? events[events.length - 1].ts : start)
    return {
      sourceId: sessionId,
      agentId,
      title: makeTitle(
        [firstUserText],
        'Kimi Code CLI · ' + new Date(start).toLocaleString()
      ),
      cwd,
      startedAt: start,
      endedAt: end,
      model: resolvedModel ?? aliasModel,
      inputTokens,
      outputTokens,
      cost: null,
      messageCount: countMessages(events),
      events
    } satisfies ParsedSession
  }
}

/** 一次请求的输入 token：非缓存输入 + 缓存写入 + 缓存命中 */
function usageOf(usage: KimiUsage): number {
  return (
    numberOrZero(usage.inputOther) +
    numberOrZero(usage.inputCacheCreation) +
    numberOrZero(usage.inputCacheRead)
  )
}

/** 工具参数：字符串原样保留，其它值转成可读文本 */
function argsText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}
