import Database from 'better-sqlite3'
import type { ArchivedEvent, ArchivedSession, EventType } from '@awp/core'
import { cleanText } from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'

const log = createLogger('archive-opencode')

interface SessionRow {
  id: string
  directory: string
  title: string | null
  model: string | null
  cost: number
  tokens_input: number
  tokens_output: number
  time_created: number
  time_updated: number
}

interface MessageRow {
  type: string
  seq: number
  time_created: number
  data: string
}

interface ParsedTool {
  id?: string
  name?: string
  state?: {
    status?: string
    input?: Record<string, unknown>
    content?: Array<{ type?: string; text?: string }>
    error?: string
  }
}

function rawOf(value: unknown): string | null {
  if (value === undefined || value === null) return null
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text
  } catch {
    return null
  }
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) {
    if (typeof content === 'string') return content
    return ''
  }
  return content
    .map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item === 'object' && typeof (item as { text?: string }).text === 'string') {
        return (item as { text: string }).text
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function parseModel(raw: string | null): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { id?: string; providerID?: string }
    if (!parsed.id) return null
    return parsed.providerID ? `${parsed.providerID}/${parsed.id}` : parsed.id
  } catch {
    return null
  }
}

function collectEvents(messages: MessageRow[]): {
  events: Array<Omit<ArchivedEvent, 'id'>>
  messageCount: number
} {
  const events: Array<Omit<ArchivedEvent, 'id'>> = []
  let seq = 0
  let messageCount = 0

  const push = (
    ts: number,
    type: EventType,
    role: string | null,
    text: string,
    toolName?: string | null,
    payloadRaw?: unknown
  ): void => {
    if (!text.trim() && type !== 'tool_call') return
    seq += 1
    events.push({
      sessionId: '',
      seq,
      ts,
      type,
      role,
      text,
      toolName: toolName ?? null,
      payloadRaw: rawOf(payloadRaw)
    })
  }

  for (const message of messages) {
    let data: Record<string, unknown>
    try {
      data = JSON.parse(message.data) as Record<string, unknown>
    } catch {
      continue
    }
    const ts = Number(message.time_created) || Date.now()

    if (message.type === 'user') {
      const text = cleanText(data.text)
      if (text) {
        push(ts, 'message', 'user', text)
        messageCount += 1
      }
      continue
    }

    if (message.type !== 'assistant') continue
    const content = Array.isArray(data.content) ? data.content : []
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      const block = item as Record<string, unknown>
      const blockType = block.type
      if (blockType === 'reasoning') {
        const text = cleanText(block.text)
        if (text) {
          push(ts, 'reasoning', 'assistant', text)
          messageCount += 1
        }
      } else if (blockType === 'text') {
        const text = cleanText(block.text)
        if (text) {
          push(ts, 'message', 'assistant', text)
          messageCount += 1
        }
      } else if (blockType === 'tool') {
        const tool = block as ParsedTool
        const input = JSON.stringify(tool.state?.input ?? {}, null, 2)
        push(ts, 'tool_call', 'assistant', cleanText(input), tool.name, tool.state?.input)
        const output =
          cleanText(contentText(tool.state?.content)) || cleanText(tool.state?.error ?? '')
        push(ts, 'tool_result', 'tool', output, tool.name)
        if (tool.name && ['write', 'edit', 'patch', 'multiedit'].includes(tool.name)) {
          const path = tool.state?.input?.filePath ?? tool.state?.input?.path
          if (typeof path === 'string') {
            push(ts, 'file_edit', 'tool', `${tool.name}: ${path}`, tool.name, tool.state?.input)
          }
        }
      }
    }
  }

  return { events, messageCount }
}

/**
 * OpenCode 的本地库（~/.local/share/opencode/opencode.db）。
 * v2 使用 session_v2 + session_message；只读打开，不碰凭据表。
 */
export async function importOpenCodeDb(
  dbPath: string,
  dbStat: { mtime: number; size: number },
  now = Date.now()
): Promise<number> {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const sessions = db
      .prepare(
        `SELECT id, directory, title, model, cost, tokens_input, tokens_output,
                time_created, time_updated
           FROM session_v2
          ORDER BY time_created ASC`
      )
      .all() as SessionRow[]
    const messageQuery = db.prepare(
      `SELECT type, seq, time_created, data
         FROM session_message
        WHERE session_id = ?
        ORDER BY seq ASC`
    )

    let imported = 0
    for (const session of sessions) {
      const messages = messageQuery.all(session.id) as MessageRow[]
      const { events, messageCount } = collectEvents(messages)
      if (events.length === 0) continue

      const id = `opencode:${session.id}`
      const workspaceId = session.directory ? ensureWorkspaceByPath(session.directory).id : null
      for (const event of events) event.sessionId = id

      const record: ArchivedSession = {
        id,
        agentId: 'opencode',
        workspaceId,
        title: session.title?.trim() || `OpenCode · ${new Date(session.time_created).toLocaleString()}`,
        cwd: session.directory || null,
        sourcePath: `${dbPath}#${session.id}`,
        sourceKind: 'sqlite',
        model: parseModel(session.model),
        startedAt: session.time_created,
        endedAt: session.time_updated,
        messageCount,
        eventCount: events.length,
        inputTokens: session.tokens_input || 0,
        outputTokens: session.tokens_output || 0,
        cost: session.cost ?? null,
        bytes: dbStat.size,
        mtime: dbStat.mtime,
        importedAt: now
      }

      upsertArchivedSession(record)
      replaceArchiveEvents(id, events)
      imported += 1
    }

    log.info('OpenCode 导入完成', { dbPath, sessions: imported })
    return imported
  } finally {
    db.close()
  }
}
