import Database from 'better-sqlite3'
import type { ArchivedEvent, ArchivedSession, EventType } from '@awp/core'
import { cleanText } from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'

const log = createLogger('archive-zcode')

/**
 * ZCode 的本地库（~/.zcode/cli/db/db.sqlite）。
 * 结构接近 OpenCode：session / message / part + model_usage / session_entry。
 * 只读打开；不读凭据与会话运行时的敏感表。
 */
interface SessionRow {
  id: string
  directory: string | null
  title: string | null
  time_created: number
  time_updated: number
}

interface MessageRow {
  id: string
  sequence: number
  time_created: number
  data: string
}

interface PartRow {
  message_id: string
  sequence: number
  time_created: number
  data: string
}

interface UsageRow {
  session_id: string
  input_tokens: number
  output_tokens: number
  cost: number
}

interface PartData {
  type?: string
  text?: string
  synthetic?: boolean
  visibility?: string
  tool?: string
  callID?: string
  state?: {
    status?: string
    input?: Record<string, unknown>
    output?: unknown
    error?: unknown
  }
  time?: { start?: number; end?: number }
  [key: string]: unknown
}

const FILE_EDIT_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'patch',
  'apply_patch',
  'create_file',
  'str_replace'
])

function rawOf(value: unknown): string | null {
  if (value === undefined || value === null) return null
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text
  } catch {
    return null
  }
}

function inputText(input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  try {
    return cleanText(JSON.stringify(input, null, 2))
  } catch {
    return ''
  }
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return cleanText(value)
  if (Array.isArray(value)) {
    return cleanText(
      value
        .map((item) => {
          if (typeof item === 'string') return item
          if (item && typeof item === 'object') {
            const text = (item as { text?: unknown }).text
            if (typeof text === 'string') return text
          }
          return ''
        })
        .filter(Boolean)
        .join('\n')
    )
  }
  return ''
}

function messageTime(data: Record<string, unknown>, fallback: number): number {
  const time = data.time as { created?: number } | undefined
  return Number(time?.created) || fallback
}

function isHiddenMessage(data: Record<string, unknown>): boolean {
  if (data.synthetic === true) return true
  const semantics = data.semantics as Record<string, unknown> | undefined
  if (semantics?.transcriptVisibility === 'hidden') return true
  if (semantics?.uiVisibility === 'hidden') return true
  return false
}

function parseModel(data: Record<string, unknown>): string | null {
  const provider = typeof data.providerId === 'string' ? data.providerId : null
  const model = typeof data.modelId === 'string' ? data.modelId : null
  if (!model) return null
  return provider ? `${provider}/${model}` : model
}

function collectEvents(
  messages: MessageRow[],
  partsOf: (messageId: string) => PartRow[]
): {
  events: Array<Omit<ArchivedEvent, 'id'>>
  messageCount: number
  model: string | null
} {
  const events: Array<Omit<ArchivedEvent, 'id'>> = []
  let seq = 0
  let messageCount = 0
  let model: string | null = null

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
    if (isHiddenMessage(data)) continue

    const role = data.role
    if (role !== 'user' && role !== 'assistant') continue
    if (role === 'assistant' && !model) model = parseModel(data)

    const ts = messageTime(data, Number(message.time_created) || Date.now())
    const parts = partsOf(message.id)

    if (role === 'user') {
      const text = parts
        .filter((part) => {
          try {
            const partData = JSON.parse(part.data) as PartData
            if (partData.type !== 'text') return false
            if (partData.synthetic === true) return false
            if (partData.visibility === 'model-only') return false
            return true
          } catch {
            return false
          }
        })
        .map((part) => cleanText((JSON.parse(part.data) as PartData).text))
        .filter(Boolean)
        .join('\n\n')
      if (text) {
        push(ts, 'message', 'user', text)
        messageCount += 1
      }
      continue
    }

    for (const part of parts) {
      let partData: PartData
      try {
        partData = JSON.parse(part.data) as PartData
      } catch {
        continue
      }
      const partTs = Number(partData.time?.start) || Number(part.time_created) || ts

      if (partData.type === 'reasoning') {
        if (partData.synthetic === true) continue
        const text = cleanText(partData.text)
        if (text) {
          push(partTs, 'reasoning', 'assistant', text)
          messageCount += 1
        }
      } else if (partData.type === 'text') {
        if (partData.synthetic === true) continue
        if (partData.visibility === 'model-only') continue
        const text = cleanText(partData.text)
        if (text) {
          push(partTs, 'message', 'assistant', text)
          messageCount += 1
        }
      } else if (partData.type === 'tool') {
        const tool = partData.tool ?? 'tool'
        const input = partData.state?.input
        push(partTs, 'tool_call', 'assistant', inputText(input), tool, input)
        const output = outputText(partData.state?.output) || outputText(partData.state?.error)
        push(partTs, 'tool_result', 'tool', output, tool)
        if (FILE_EDIT_TOOLS.has(tool.toLowerCase()) && input) {
          const path = input.file_path ?? input.filePath ?? input.path ?? input.target_file
          if (typeof path === 'string') {
            push(partTs, 'file_edit', 'tool', `${tool}: ${path}`, tool, input)
          }
        }
      }
    }
  }

  return { events, messageCount, model }
}

function loadUsage(db: Database.Database): {
  tokens: Map<string, { input: number; output: number; cost: number }>
} {
  const tokens = new Map<string, { input: number; output: number; cost: number }>()
  try {
    const rows = db
      .prepare(
        `SELECT session_id,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                0 AS cost
           FROM model_usage
          GROUP BY session_id`
      )
      .all() as UsageRow[]
    for (const row of rows) {
      tokens.set(row.session_id, {
        input: row.input_tokens || 0,
        output: row.output_tokens || 0,
        cost: row.cost || 0
      })
    }
  } catch (error) {
    log.debug('ZCode model_usage 不可用', { error: String(error) })
  }
  return { tokens }
}

export async function importZCodeDb(
  dbPath: string,
  dbStat: { mtime: number; size: number },
  now = Date.now()
): Promise<number> {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const sessions = db
      .prepare(
        `SELECT id, directory, title, time_created, time_updated
           FROM session
          WHERE COALESCE(time_deleted, 0) = 0
          ORDER BY time_created ASC`
      )
      .all() as SessionRow[]
    const messageQuery = db.prepare(
      `SELECT id, sequence, time_created, data
         FROM message
        WHERE session_id = ?
        ORDER BY sequence ASC`
    )
    const partQuery = db.prepare(
      `SELECT message_id, sequence, time_created, data
         FROM part
        WHERE message_id = ?
        ORDER BY sequence ASC, time_created ASC, id ASC`
    )
    const { tokens } = loadUsage(db)

    let imported = 0
    for (const session of sessions) {
      const messages = messageQuery.all(session.id) as MessageRow[]
      const { events, messageCount, model } = collectEvents(
        messages,
        (messageId) => partQuery.all(messageId) as PartRow[]
      )
      if (events.length === 0) continue

      const id = `zcode:${session.id}`
      const workspaceId = session.directory ? ensureWorkspaceByPath(session.directory).id : null
      for (const event of events) event.sessionId = id

      const usage = tokens.get(session.id)
      const record: ArchivedSession = {
        id,
        agentId: 'zcode',
        workspaceId,
        title:
          session.title?.trim() ||
          `ZCode · ${new Date(session.time_created).toLocaleString()}`,
        cwd: session.directory || null,
        sourcePath: `${dbPath}#${session.id}`,
        sourceKind: 'sqlite',
        model,
        startedAt: session.time_created,
        endedAt: session.time_updated,
        messageCount,
        eventCount: events.length,
        inputTokens: usage?.input ?? 0,
        outputTokens: usage?.output ?? 0,
        cost: usage?.cost ?? null,
        bytes: dbStat.size,
        mtime: dbStat.mtime,
        importedAt: now
      }

      upsertArchivedSession(record)
      replaceArchiveEvents(id, events)
      imported += 1
    }

    log.info('ZCode 导入完成', { dbPath, sessions: imported })
    return imported
  } finally {
    db.close()
  }
}
