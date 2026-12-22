/**
 * ChatGPT 桌面端（GUI）的会话解析（SQLite 来源）。
 *
 * 本机实测：ChatGPT 桌面端是 Microsoft Store 包 OpenAI.Codex（Appx 显示名 ChatGPT，
 * 应用目录 app/ChatGPT.exe），本地会话数据在 ~/.codex 的两个 SQLite 库：
 *   · state_5.sqlite → threads（id / title / cwd / model / originator / created_at ...）
 *   · thread_history_1.sqlite → thread_items（thread_id / item_id / rollout_ordinal / item_type / item_json）
 *
 * 只取 threads.originator = 'Codex Desktop' 的线程；item_json 字段按本机样本反推：
 *   · userMessage：content[].text
 *   · agentMessage：text
 *   · reasoning：content[] / summary[]
 *   · commandExecution：command / aggregatedOutput
 *   · fileChange：changes[]（path / kind / diff）
 *   · mcpToolCall：server / tool / arguments / result.content[].text / error.message
 *   · webSearch：query / results[].title / url
 *   · plan：text
 *   · contextCompaction：只有 id，跳过
 *
 * 与 ZCode 一样，这里只放「行 → 统一事件」的纯逻辑，数据库访问留在主进程。
 * threads.tokens_used 只有总量、没有 input/output 拆分，因此不计入 token 字段，避免臆测分配。
 *
 * 来源二：Codex rollout 压缩日志（%USERPROFILE%/.codex/sessions 下的 .jsonl.zst 与
 * archived_sessions 下的 .jsonl.zst），由 chatGptGuiRolloutParser 解析。
 * 归属（接管已下线的 chatgpt 条目后重算）：
 * - 未压缩的 .jsonl rollout 归 Codex CLI 条目（codex），本条目不碰，两边不重叠；
 * - 压缩的 .jsonl.zst rollout 归本条目（ChatGPT GUI）；
 * - SQLite 里的桌面端线程只在**本地没有 rollout 文件**时归档，否则同一对话会两份。
 */

import { createCodexRolloutParser } from './codex'
import {
  cleanText,
  countMessages,
  makeTitle,
  resequence,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession,
  type SessionParser
} from './types'

export interface ChatGptGuiThreadRow {
  id: string
  title?: string | null
  cwd?: string | null
  model?: string | null
  rollout_path?: string | null
  originator?: string | null
  created_at?: number | null
  updated_at?: number | null
  archived?: number | null
}

export interface ChatGptGuiItemRow {
  thread_id: string
  item_id: string
  rollout_ordinal?: number | null
  created_at_ms?: number | null
  item_type: string
  item_json: string
}

export interface ChatGptGuiIssue {
  line: number | null
  message: string
}

export interface ChatGptGuiParseOptions {
  onIssue?: (issue: ChatGptGuiIssue) => void
  /** 单个会话的事件数上限（内存护栏） */
  maxEvents?: number
}

/** 去掉 Windows 长路径前缀 \\?\ */
function stripLongPathPrefix(value: string): string {
  return value.replace(/^\\\\\?\\/, '')
}

function timestampOf(value: unknown): number | null {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return num < 100_000_000_000 ? num * 1000 : num
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return ''
      const block = item as { text?: unknown }
      return typeof block.text === 'string' ? block.text : ''
    })
    .filter(Boolean)
    .join('\n')
}

function argsText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

/** 线程行 + item 行 → 统一事件。坏 item_json 跳过并上报，不影响其它 item。 */
export function parseChatGptGuiSession(
  thread: ChatGptGuiThreadRow,
  items: ChatGptGuiItemRow[],
  options: ChatGptGuiParseOptions = {}
): ParsedSession | null {
  const { onIssue, maxEvents } = options
  const events: ParsedEvent[] = []
  let capped = false
  let lastTs = timestampOf(thread.created_at) ?? Date.now()
  let startedAt: number | null = null
  let endedAt: number | null = null
  let firstUserText: string | null = null

  const push = (
    ts: number,
    type: ParsedEvent['type'],
    role: ParsedRole | undefined,
    text: string,
    extra?: { toolName?: string; payloadRaw?: unknown }
  ): void => {
    if (!text.trim() && type !== 'tool_call') return
    if (maxEvents !== undefined && events.length >= maxEvents) {
      if (!capped) {
        capped = true
        onIssue?.({
          line: null,
          message: `事件数达到上限 ${maxEvents}，后续事件被丢弃`
        })
      }
      return
    }
    events.push({ seq: 0, ts, type, role, text, ...extra })
  }

  items.forEach((row, index) => {
    let data: Record<string, unknown>
    try {
      const parsed = JSON.parse(row.item_json) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not object')
      }
      data = parsed as Record<string, unknown>
    } catch {
      onIssue?.({ line: index + 1, message: 'item_json 不是合法 JSON，已跳过' })
      return
    }

    const stamp = timestampOf(row.created_at_ms)
    const ts = stamp ?? lastTs
    if (stamp !== null) {
      if (startedAt === null) startedAt = stamp
      endedAt = stamp
      lastTs = stamp
    }

    const type = row.item_type || (typeof data.type === 'string' ? data.type : '')

    if (type === 'userMessage') {
      const text = cleanText(contentText(data.content))
      if (!text) return
      push(ts, 'message', 'user', text)
      if (!firstUserText) firstUserText = text
      return
    }

    if (type === 'agentMessage') {
      const text = cleanText(typeof data.text === 'string' ? data.text : '')
      if (text) push(ts, 'message', 'assistant', text)
      return
    }

    if (type === 'reasoning') {
      const text = cleanText(
        contentText(data.content) || contentText(data.summary)
      )
      if (text) push(ts, 'reasoning', 'assistant', text)
      return
    }

    if (type === 'commandExecution') {
      const command = typeof data.command === 'string' ? data.command : ''
      const payloadRaw = {
        command,
        cwd: typeof data.cwd === 'string' ? data.cwd : null,
        status: typeof data.status === 'string' ? data.status : null,
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : null
      }
      push(ts, 'tool_call', 'assistant', cleanText(command), {
        toolName: 'command_execution',
        payloadRaw
      })
      const output = cleanText(
        typeof data.aggregatedOutput === 'string' ? data.aggregatedOutput : ''
      )
      if (output) {
        push(ts, 'tool_result', 'tool', output, { toolName: 'command_execution' })
      }
      return
    }

    if (type === 'fileChange') {
      const changes = Array.isArray(data.changes) ? data.changes : []
      const summary: Array<{ path: string; kind: string }> = []
      for (const item of changes) {
        if (!item || typeof item !== 'object') continue
        const change = item as Record<string, unknown>
        const path = typeof change.path === 'string' ? change.path : ''
        if (!path) continue
        const kindRaw = change.kind
        const kind =
          typeof kindRaw === 'string'
            ? kindRaw
            : kindRaw && typeof kindRaw === 'object' && typeof (kindRaw as { type?: unknown }).type === 'string'
              ? ((kindRaw as { type: string }).type)
              : 'change'
        summary.push({ path, kind })
      }
      if (summary.length > 0) {
        push(ts, 'tool_call', 'assistant', cleanText(argsText({ changes: summary })), {
          toolName: 'file_change',
          payloadRaw: { changes: summary }
        })
        for (const entry of summary) {
          push(ts, 'file_edit', 'tool', `${entry.kind}: ${entry.path}`, {
            toolName: 'file_change',
            payloadRaw: entry
          })
        }
      }
      return
    }

    if (type === 'mcpToolCall') {
      const server = typeof data.server === 'string' ? data.server : ''
      const tool = typeof data.tool === 'string' ? data.tool : ''
      const name = server && tool ? `${server}.${tool}` : tool || server || 'mcp_tool'
      const payloadRaw = data.arguments ?? {}
      push(ts, 'tool_call', 'assistant', cleanText(argsText(payloadRaw)), {
        toolName: name,
        payloadRaw
      })
      let output = ''
      const result = data.result as Record<string, unknown> | undefined
      if (result && typeof result === 'object') {
        output = cleanText(contentText(result.content))
      }
      if (!output) {
        const error = data.error as Record<string, unknown> | undefined
        if (error && typeof error === 'object' && typeof error.message === 'string') {
          output = cleanText(error.message)
        }
      }
      if (output) push(ts, 'tool_result', 'tool', output, { toolName: name })
      return
    }

    if (type === 'plan') {
      const text = cleanText(typeof data.text === 'string' ? data.text : '')
      if (text) push(ts, 'message', 'assistant', text)
      return
    }

    if (type === 'webSearch') {
      const query = typeof data.query === 'string' ? data.query : ''
      push(ts, 'tool_call', 'assistant', cleanText(query), {
        toolName: 'web_search',
        payloadRaw: { query }
      })
      const results = Array.isArray(data.results) ? data.results : []
      const lines = results
        .map((item) => {
          if (!item || typeof item !== 'object') return ''
          const entry = item as Record<string, unknown>
          const title = typeof entry.title === 'string' ? entry.title : ''
          const url = typeof entry.url === 'string' ? entry.url : ''
          return [title, url].filter(Boolean).join(' ')
        })
        .filter(Boolean)
      if (lines.length > 0) {
        push(ts, 'tool_result', 'tool', cleanText(lines.join('\n')), {
          toolName: 'web_search'
        })
      }
      return
    }

    // contextCompaction 只有 id，不产出事件；未知类型同样跳过
  })

  if (events.length === 0) return null
  resequence(events)

  const threadStart = timestampOf(thread.created_at)
  const threadEnd = timestampOf(thread.updated_at)
  const start = threadStart ?? startedAt ?? events[0]?.ts ?? lastTs
  const end =
    threadEnd ?? endedAt ?? events[events.length - 1]?.ts ?? start
  const sourceId = thread.id?.trim() || null
  const cwdRaw = typeof thread.cwd === 'string' ? stripLongPathPrefix(thread.cwd).trim() : ''

  return {
    sourceId,
    agentId: 'chatgpt-gui',
    title:
      (typeof thread.title === 'string' && thread.title.trim()) ||
      makeTitle(
        [firstUserText],
        'ChatGPT GUI · ' + new Date(start).toLocaleString()
      ),
    cwd: cwdRaw || null,
    startedAt: start,
    endedAt: end,
    model: typeof thread.model === 'string' && thread.model.trim() ? thread.model.trim() : null,
    inputTokens: 0,
    outputTokens: 0,
    cost: null,
    messageCount: countMessages(events),
    events
  }
}

/* ------------------------------------------------------------------ */
/* 来源二：Codex rollout 压缩日志（.jsonl.zst / .jsonl.zstd） */
/* ------------------------------------------------------------------ */

/**
 * Codex rollout 的压缩日志解析（与 Codex CLI 共用同一落盘格式）。
 *
 * 原先由已下线的 chatgpt 条目读取；条目移除后由 ChatGPT GUI 条目接管，
 * 归档里的 agentId 同样是 chatgpt-gui。
 *
 * 只接受压缩扩展名：未压缩的 .jsonl 仍归 Codex CLI 条目（codex），
 * 两边不重叠，同一段对话不会进两次归档。
 */
export const chatGptGuiRolloutParser: SessionParser = createCodexRolloutParser({
  id: 'chatgpt-gui-rollout',
  agentId: 'chatgpt-gui',
  fallbackLabel: 'ChatGPT GUI',
  acceptPath: (sourcePath) => /\.(?:jsonl\.zst|jsonl\.zstd)$/i.test(sourcePath)
})
