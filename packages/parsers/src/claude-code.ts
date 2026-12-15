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

interface ClaudeBlock {
  type?: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
}

interface ClaudeUsage {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

interface ClaudeMessage {
  role?: string
  model?: string
  content?: string | ClaudeBlock[]
  usage?: ClaudeUsage
}

interface ClaudeLine {
  type?: string
  sessionId?: string
  timestamp?: string
  cwd?: string
  version?: string
  model?: string
  isSidechain?: boolean
  isMeta?: boolean
  subtype?: string
  message?: ClaudeMessage
  attachment?: { type?: string; identity?: { modelId?: string } }
  aiTitle?: string
  lastPrompt?: string
  totalCostUSD?: number
  modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number } | undefined>
}

/** Claude Code 落盘的行类型（2.x 采样）；未列出的类型一律忽略 */
const CLAUDE_LINE_TYPES = new Set([
  'mode',
  'permission-mode',
  'system',
  'user',
  'assistant',
  'attachment',
  'file-history-snapshot',
  'last-prompt',
  'ai-title',
  'cost-state',
  'queue-operation',
  'tools-used',
  'atis-latch',
  'api-request',
  'api-request-shape',
  'api-request-blob',
  'summary'
])

/** 模型名尾部带上下文标记（zhipu/glm-5.3-flash[1m]），归档里去掉 */
function normalizeModel(value: string | undefined | null): string | null {
  if (!value) return null
  const text = value.trim()
  if (!text) return null
  return text.replace(/\[[0-9a-z]+\]$/i, '')
}

/** tool_result 的 content 可能是字符串，也可能是 [{type:'text',text}] */
function resultText(content: unknown): string {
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

/** 斜杠命令 / 本地命令的回显不是用户发言 */
function isCommandEcho(text: string): boolean {
  return /^<(command-name|command-message|local-command|bash-input|bash-stdout|user-prompt-submit)/.test(
    text.trim()
  )
}

/**
 * Claude Code 会话 JSONL（~/.claude/projects/<项目slug>/<sessionId>.jsonl）：
 * - user / assistant 混排，message.content 里是 thinking / text / tool_use / tool_result 块
 * - attachment 行是系统提示（环境、技能、指令），不进时间线
 * - ai-title 给会话标题，cost-state 给总花费
 */
export const claudeCodeParser: SessionParser = {
  id: 'claude-code',
  agentId: 'claude-code',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as ClaudeLine
      if (typeof line.type !== 'string') return 0
      if (!CLAUDE_LINE_TYPES.has(line.type)) return 0
      return line.sessionId ? 1 : 0.6
    } catch {
      return 0
    }
  },

  parse({ text, agentId, onIssue, maxEvents }) {
    const sink = createEventSink({ maxEvents, onIssue })
    const events = sink.events
    /** tool_use id → 工具名，工具结果回来时才知道是哪个工具 */
    const toolNames = new Map<string, string>()
    let sourceId: string | null = null
    let cwd: string | null = null
    let model: string | null = null
    let inputTokens = 0
    let outputTokens = 0
    let cost: number | null = null
    let aiTitle: string | null = null
    let lastPrompt: string | null = null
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
      let line: ClaudeLine
      try {
        line = JSON.parse(raw) as ClaudeLine
      } catch {
        onIssue?.({
          kind: 'malformed-line',
          line: index + 1,
          message: '这一行不是合法 JSON，已跳过'
        })
        continue
      }
      const stamp = toTimestamp(line.timestamp)
      const ts = stamp ?? lastTs
      lastTs = ts
      if (stamp !== null) {
        if (startedAt === null) startedAt = stamp
        endedAt = stamp
      }
      if (!sourceId && typeof line.sessionId === 'string' && line.sessionId) {
        sourceId = line.sessionId
      }
      if (!cwd && typeof line.cwd === 'string' && line.cwd) cwd = line.cwd

      switch (line.type) {
        case 'user': {
          // isMeta 是框架合成的提示，isSidechain 是子代理旁支，都不进主时间线
          if (line.isMeta || line.isSidechain) break
          const content = line.message?.content
          if (typeof content === 'string') {
            const value = cleanText(content)
            if (!value || isCommandEcho(value)) break
            push(ts, 'message', 'user', value)
            if (!firstUserText) firstUserText = value
            break
          }
          if (!Array.isArray(content)) break
          for (const block of content) {
            if (block.type === 'tool_result') {
              const value = cleanText(resultText(block.content))
              const toolName = block.tool_use_id ? toolNames.get(block.tool_use_id) : undefined
              push(ts, 'tool_result', 'tool', value, { toolName })
            } else if (block.type === 'text') {
              const value = cleanText(block.text)
              if (!value || isCommandEcho(value)) continue
              push(ts, 'message', 'user', value)
              if (!firstUserText) firstUserText = value
            }
          }
          break
        }

        case 'assistant': {
          const message = line.message
          if (!message) break
          const messageModel = normalizeModel(message.model)
          if (messageModel) model = messageModel
          const usage = message.usage
          if (usage) {
            // 缓存命中的输入也算上下文输入，归到一起更好对齐面板上的用量
            inputTokens +=
              (usage.input_tokens ?? 0) +
              (usage.cache_creation_input_tokens ?? 0) +
              (usage.cache_read_input_tokens ?? 0)
            outputTokens += usage.output_tokens ?? 0
          }
          const content = message.content
          if (typeof content === 'string') {
            const value = cleanText(content)
            if (value) push(ts, 'message', 'assistant', value)
            break
          }
          if (!Array.isArray(content)) break
          for (const block of content) {
            if (block.type === 'thinking') {
              const value = cleanText(block.thinking)
              if (value) push(ts, 'reasoning', 'assistant', value)
            } else if (block.type === 'text') {
              const value = cleanText(block.text)
              if (value) push(ts, 'message', 'assistant', value)
            } else if (block.type === 'tool_use') {
              const name = typeof block.name === 'string' && block.name ? block.name : 'tool'
              if (block.id) toolNames.set(block.id, name)
              const args =
                typeof block.input === 'string'
                  ? block.input
                  : JSON.stringify(block.input ?? {}, null, 2)
              push(ts, 'tool_call', 'assistant', cleanText(args), {
                toolName: name,
                payloadRaw: block.input
              })
            }
          }
          break
        }

        case 'system': {
          // init 行带 cwd / version / model，正文是启动横幅
          if (line.subtype === 'init') {
            if (typeof line.cwd === 'string' && line.cwd) cwd = line.cwd
            const initModel = normalizeModel(line.model)
            if (initModel) model = initModel
          }
          break
        }

        case 'attachment': {
          const modelId = line.attachment?.identity?.modelId
          const attachmentModel = normalizeModel(modelId)
          if (attachmentModel) model = attachmentModel
          break
        }

        case 'ai-title': {
          if (typeof line.aiTitle === 'string' && line.aiTitle.trim()) {
            aiTitle = line.aiTitle
          }
          break
        }

        case 'last-prompt': {
          if (typeof line.lastPrompt === 'string' && line.lastPrompt.trim()) {
            lastPrompt = line.lastPrompt
          }
          break
        }

        case 'cost-state': {
          if (typeof line.totalCostUSD === 'number') cost = line.totalCostUSD
          // 没有逐条 usage 时，用汇总表兜底
          if (inputTokens === 0 && line.modelUsage) {
            for (const usage of Object.values(line.modelUsage)) {
              inputTokens += usage?.inputTokens ?? 0
              outputTokens += usage?.outputTokens ?? 0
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
    const end = endedAt ?? (events.length ? events[events.length - 1].ts : start)
    return {
      sourceId,
      agentId,
      title: makeTitle(
        [aiTitle, firstUserText, lastPrompt],
        `Claude Code · ${new Date(start).toLocaleString()}`
      ),
      cwd,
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
