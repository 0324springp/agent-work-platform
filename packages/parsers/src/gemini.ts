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

interface GeminiPart {
  text?: string
}

interface GeminiThought {
  subject?: string
  description?: string
  timestamp?: string
}

interface GeminiTokens {
  input?: number
  output?: number
  cached?: number
  thoughts?: number
  tool?: number
  total?: number
}

interface GeminiLine {
  id?: string
  timestamp?: string
  type?: string
  sessionId?: string
  projectHash?: string
  startTime?: string
  lastUpdated?: string
  kind?: string
  content?: string | GeminiPart[]
  thoughts?: GeminiThought[]
  model?: string
  tokens?: GeminiTokens
  $set?: unknown
}

/** 框架注入的上下文块，不是用户发言 */
const SYNTHETIC_PREFIXES = [
  '<session_context>',
  '<environment_details>',
  '<system-reminder>',
  '<local-command'
]

function isSynthetic(text: string): boolean {
  const trimmed = text.trimStart()
  return SYNTHETIC_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

/**
 * 工作区目录只能从注入的上下文块里捞：Gemini 的会话文件不带 cwd，
 * 但首条 user 消息的 <session_context> 里会列出 **Workspace Directories**。
 */
function extractWorkspace(text: string): string | null {
  const marked = text.match(/\*\*Workspace Directories:\*\*\s*\r?\n\s*-\s*([^\r\n]+)/)
  if (marked?.[1]) return marked[1].trim()
  const fallback = text.match(/-\s+([A-Za-z]:\\[^\r\n*]+)/)
  return fallback?.[1] ? fallback[1].trim() : null
}

function isAsciiWord(char: string): boolean {
  return /[A-Za-z0-9]/.test(char)
}

/**
 * Gemini 的 thoughts 是流式写入的碎片：有 subject 的是一条完整思考，
 * subject 为空的是同一条思考的续写。碎片边界落在词与词之间，
 * 两侧都是 ASCII 字母数字时补一个空格（英文），CJK 之间不补。
 */
function joinFragments(parts: string[]): string {
  let out = ''
  for (const part of parts) {
    if (!out) {
      out = part
      continue
    }
    const prev = out[out.length - 1]
    const next = part[0]
    if (prev && next && isAsciiWord(prev) && isAsciiWord(next)) out += ' ' + part
    else out += part
  }
  return out
}

function buildThoughts(thoughts: GeminiThought[]): string {
  const groups: Array<{ subject: string; parts: string[] }> = []
  for (const thought of thoughts) {
    const description = typeof thought.description === 'string' ? thought.description : ''
    if (!description) continue
    const subject = typeof thought.subject === 'string' ? thought.subject.trim() : ''
    const last = groups[groups.length - 1]
    if (subject) {
      if (last && last.subject === subject) last.parts.push(description)
      else groups.push({ subject, parts: [description] })
    } else if (last) {
      last.parts.push(description)
    } else {
      groups.push({ subject: '', parts: [description] })
    }
  }
  return groups
    .map((group) => {
      const body = joinFragments(group.parts)
      return group.subject ? group.subject + '\n' + body : body
    })
    .filter((text) => text.trim().length > 0)
    .join('\n\n')
}

/**
 * Gemini CLI 会话检查点（~/.gemini/tmp/<项目slug>/chats/session-*.jsonl）：
 * - 首行是会话元信息（kind=main）
 * - user / gemini 两种条目，另有 {"$set":{...}} 的元数据补丁行，忽略
 */
export const geminiParser: SessionParser = {
  id: 'gemini',
  agentId: 'gemini',

  sniff({ text, sourcePath }) {
    if (!sourcePath.endsWith('.jsonl')) return 0
    const first = text.split(/\r?\n/, 1)[0]?.trim()
    if (!first) return 0
    try {
      const line = JSON.parse(first) as GeminiLine
      if (line.kind === 'main' && typeof line.sessionId === 'string') return 1
      if (typeof line.sessionId === 'string' && typeof line.startTime === 'string') return 0.8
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
      let line: GeminiLine
      try {
        line = JSON.parse(raw) as GeminiLine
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

      // 元信息行：kind=main
      if (line.kind === 'main') {
        if (!sourceId && typeof line.sessionId === 'string') sourceId = line.sessionId
        const start = toTimestamp(line.startTime)
        if (start !== null && startedAt === null) startedAt = start
        continue
      }
      if (line.$set !== undefined) continue
      if (stamp !== null) {
        if (startedAt === null) startedAt = stamp
        endedAt = stamp
      }

      if (line.type === 'user') {
        const parts = Array.isArray(line.content)
          ? line.content.map((part) => (typeof part.text === 'string' ? part.text : '')).filter(Boolean)
          : typeof line.content === 'string'
            ? [line.content]
            : []
        const value = cleanText(parts.join('\n'))
        if (!value) continue
        if (isSynthetic(value)) {
          // 上下文块里带工作区目录，顺手捞出来当 cwd
          if (!cwd) cwd = extractWorkspace(value)
          continue
        }
        push(ts, 'message', 'user', value)
        if (!firstUserText) firstUserText = value
        continue
      }

      if (line.type === 'gemini') {
        if (typeof line.model === 'string' && line.model.trim()) model = line.model.trim()
        const tokens = line.tokens
        if (tokens) {
          inputTokens += tokens.input ?? 0
          outputTokens += tokens.output ?? 0
        }
        const thoughts = Array.isArray(line.thoughts) ? buildThoughts(line.thoughts) : ''
        if (thoughts) push(ts, 'reasoning', 'assistant', cleanText(thoughts))
        const content = typeof line.content === 'string' ? line.content : ''
        const value = cleanText(content)
        if (value) push(ts, 'message', 'assistant', value)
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
      title: makeTitle([firstUserText], 'Gemini CLI · ' + new Date(start).toLocaleString()),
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
