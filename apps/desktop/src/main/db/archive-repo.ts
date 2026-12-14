import type {
  ArchiveSearchHit,
  ArchiveStats,
  ArchivedEvent,
  ArchivedSession,
  EventType
} from '@awp/core'
import { FTS_TEXT_LIMIT, getDb } from './index'
import { planSearchQuery } from './search-query'

interface ArchiveSessionRow {
  id: string
  agent_id: string
  workspace_id: string | null
  title: string
  cwd: string | null
  source_path: string
  source_kind: string
  model: string | null
  started_at: number
  ended_at: number | null
  message_count: number
  event_count: number
  input_tokens: number
  output_tokens: number
  cost: number | null
  bytes: number
  mtime: number
  imported_at: number
}

interface ArchiveEventRow {
  id: number
  session_id: string
  seq: number
  ts: number
  type: string
  role: string | null
  text: string
  tool_name: string | null
  payload_raw: string | null
}

function toSession(row: ArchiveSessionRow): ArchivedSession {
  return {
    id: row.id,
    agentId: row.agent_id,
    workspaceId: row.workspace_id,
    title: row.title,
    cwd: row.cwd,
    sourcePath: row.source_path,
    sourceKind: row.source_kind as ArchivedSession['sourceKind'],
    model: row.model,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    messageCount: row.message_count,
    eventCount: row.event_count,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cost: row.cost,
    bytes: row.bytes,
    mtime: row.mtime,
    importedAt: row.imported_at
  }
}

function toEvent(row: ArchiveEventRow): ArchivedEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    ts: row.ts,
    type: row.type as EventType,
    role: row.role,
    text: row.text,
    toolName: row.tool_name,
    payloadRaw: row.payload_raw
  }
}

export function listArchivedSessions(agentId?: string): ArchivedSession[] {
  const rows = (
    agentId
      ? getDb()
          .prepare('SELECT * FROM archived_sessions WHERE agent_id = ? ORDER BY started_at DESC')
          .all(agentId)
      : getDb().prepare('SELECT * FROM archived_sessions ORDER BY started_at DESC').all()
  ) as ArchiveSessionRow[]
  return rows.map(toSession)
}

export function getArchivedSession(id: string): ArchivedSession | null {
  const row = getDb().prepare('SELECT * FROM archived_sessions WHERE id = ?').get(id) as
    | ArchiveSessionRow
    | undefined
  return row ? toSession(row) : null
}

export function getArchivedSourceState(sourcePath: string): { mtime: number; bytes: number } | null {
  const row = getDb()
    .prepare('SELECT mtime, bytes FROM archived_sessions WHERE source_path = ?')
    .get(sourcePath) as { mtime: number; bytes: number } | undefined
  return row ?? null
}

export function upsertArchivedSession(record: ArchivedSession): void {
  getDb()
    .prepare(
      `INSERT INTO archived_sessions
        (id, agent_id, workspace_id, title, cwd, source_path, source_kind, model,
         started_at, ended_at, message_count, event_count, input_tokens, output_tokens,
         cost, bytes, mtime, imported_at)
       VALUES
        (@id, @agentId, @workspaceId, @title, @cwd, @sourcePath, @sourceKind, @model,
         @startedAt, @endedAt, @messageCount, @eventCount, @inputTokens, @outputTokens,
         @cost, @bytes, @mtime, @importedAt)
       ON CONFLICT(id) DO UPDATE SET
         agent_id = excluded.agent_id,
         workspace_id = excluded.workspace_id,
         title = excluded.title,
         cwd = excluded.cwd,
         source_path = excluded.source_path,
         source_kind = excluded.source_kind,
         model = excluded.model,
         started_at = excluded.started_at,
         ended_at = excluded.ended_at,
         message_count = excluded.message_count,
         event_count = excluded.event_count,
         input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens,
         cost = excluded.cost,
         bytes = excluded.bytes,
         mtime = excluded.mtime,
         imported_at = excluded.imported_at`
    )
    .run(record)
}

export function replaceArchiveEvents(
  sessionId: string,
  events: Array<Omit<ArchivedEvent, 'id'>>
): void {
  const db = getDb()
  const run = db.transaction(() => {
    db.prepare('DELETE FROM archive_events_fts WHERE rowid IN (SELECT id FROM archive_events WHERE session_id = ?)').run(
      sessionId
    )
    db.prepare('DELETE FROM archive_events WHERE session_id = ?').run(sessionId)
    const insert = db.prepare(
      `INSERT INTO archive_events
        (session_id, seq, ts, type, role, text, tool_name, payload_raw)
       VALUES (@sessionId, @seq, @ts, @type, @role, @text, @toolName, @payloadRaw)`
    )
    const insertFts = db.prepare('INSERT INTO archive_events_fts (rowid, text) VALUES (?, ?)')
    for (const event of events) {
      const result = insert.run({
        sessionId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        role: event.role,
        text: event.text,
        toolName: event.toolName,
        payloadRaw: event.payloadRaw
      })
      if (event.text.trim()) insertFts.run(result.lastInsertRowid, ftsText(event.text))
    }
  })
  run()
}

export function listArchivedEvents(
  sessionId: string,
  offset = 0,
  limit = 2000
): ArchivedEvent[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM archive_events
        WHERE session_id = ?
        ORDER BY seq ASC
        LIMIT ? OFFSET ?`
    )
    .all(sessionId, limit, offset) as ArchiveEventRow[]
  return rows.map(toEvent)
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

/** 写入 trigram 索引的正文长度上限，避免索引体积随长工具输出线性膨胀 */
function ftsText(text: string): string {
  return text.length > FTS_TEXT_LIMIT ? text.slice(0, FTS_TEXT_LIMIT) : text
}

export function searchArchive(
  query: string,
  agentId: string | undefined,
  limit = 50
): ArchiveSearchHit[] {
  const db = getDb()
  const plan = planSearchQuery(query)
  if (!plan.match) {
    // 没有能被 trigram 索引的词（太短），退回 LIKE 全表扫描
    const rows = db
      .prepare(
        `SELECT e.*, s.agent_id, s.title AS session_title, s.cwd,
                (SELECT ls.id FROM sessions ls
                  WHERE ls.archive_session_id = s.id
                  ORDER BY ls.started_at DESC LIMIT 1) AS live_session_id
           FROM archive_events e
           JOIN archived_sessions s ON s.id = e.session_id
          WHERE e.text LIKE @like ESCAPE '\\'
            AND (@agentId IS NULL OR s.agent_id = @agentId)
          ORDER BY e.ts DESC
          LIMIT @limit`
      )
      .all({ like: `%${escapeLike(query)}%`, agentId: agentId ?? null, limit }) as Array<
      ArchiveEventRow & {
        agent_id: string
        session_title: string
        cwd: string | null
        live_session_id: string | null
      }
    >
    return rows.map((row) => {
      const index = row.text.toLowerCase().indexOf(query.toLowerCase())
      const start = Math.max(0, index - 40)
      const snippet =
        index < 0
          ? row.text.slice(0, 120)
          : `…${row.text.slice(start, index)}[${row.text.slice(index, index + query.length)}]${row.text.slice(index + query.length, index + query.length + 60)}…`
      return {
        eventId: row.id,
        sessionId: row.session_id,
        seq: row.seq,
        ts: row.ts,
        type: row.type as EventType,
        role: row.role,
        toolName: row.tool_name,
        snippet,
        sessionTitle: row.session_title,
        agentId: row.agent_id,
        cwd: row.cwd,
        liveSessionId: row.live_session_id
      }
    })
  }

  // 过短的词已被剔除；剩余词按短语 AND 连接（每个短语内部仍要求相邻）
  const match = plan.match as string
  const rows = db
    .prepare(
      `SELECT e.*, s.agent_id, s.title AS session_title, s.cwd,
              snippet(archive_events_fts, 0, '[', ']', '…', 12) AS snippet,
              (SELECT ls.id FROM sessions ls
                WHERE ls.archive_session_id = s.id
                ORDER BY ls.started_at DESC LIMIT 1) AS live_session_id
         FROM archive_events_fts
         JOIN archive_events e ON e.id = archive_events_fts.rowid
         JOIN archived_sessions s ON s.id = e.session_id
        WHERE archive_events_fts MATCH @match
          AND (@agentId IS NULL OR s.agent_id = @agentId)
        ORDER BY e.ts DESC
        LIMIT @limit`
    )
    .all({ match, agentId: agentId ?? null, limit }) as Array<
    ArchiveEventRow & {
      agent_id: string
      session_title: string
      cwd: string | null
      snippet: string
      live_session_id: string | null
    }
  >
  return rows.map((row) => ({
    eventId: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    ts: row.ts,
    type: row.type as EventType,
    role: row.role,
    toolName: row.tool_name,
    snippet: row.snippet,
    sessionTitle: row.session_title,
    agentId: row.agent_id,
    cwd: row.cwd,
    liveSessionId: row.live_session_id
  }))
}

export function archiveStats(): ArchiveStats {
  const db = getDb()
  const total = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(event_count), 0) AS events,
              COALESCE(SUM(input_tokens), 0) AS inputTokens,
              COALESCE(SUM(output_tokens), 0) AS outputTokens,
              COALESCE(SUM(cost), 0) AS cost
         FROM archived_sessions`
    )
    .get() as {
    sessions: number
    events: number
    inputTokens: number
    outputTokens: number
    cost: number
  }
  const byAgent = db
    .prepare(
      `SELECT agent_id AS agentId,
              COUNT(*) AS sessions,
              COALESCE(SUM(event_count), 0) AS events,
              COALESCE(SUM(input_tokens), 0) AS inputTokens,
              COALESCE(SUM(output_tokens), 0) AS outputTokens,
              COALESCE(SUM(cost), 0) AS cost
         FROM archived_sessions
        GROUP BY agent_id
        ORDER BY sessions DESC`
    )
    .all() as ArchiveStats['byAgent']
  const meta = db
    .prepare("SELECT value FROM settings WHERE key = 'archive.lastImportAt'")
    .get() as { value: string } | undefined
  return {
    ...total,
    byAgent,
    lastImportAt: meta ? Number(meta.value) || null : null
  }
}

export function removeArchivedSession(id: string): void {
  const db = getDb()
  const run = db.transaction(() => {
    db.prepare('DELETE FROM archive_events_fts WHERE rowid IN (SELECT id FROM archive_events WHERE session_id = ?)').run(
      id
    )
    db.prepare('DELETE FROM archived_sessions WHERE id = ?').run(id)
  })
  run()
}

/**
 * 保留窗口：按天数裁剪会话，再按单会话事件上限保留最近的事件。
 * 返回删掉的会话数。
 */
export function pruneArchive(retentionDays: number, maxEventsPerSession: number): number {
  const db = getDb()
  const cutoff = retentionDays > 0 ? Date.now() - retentionDays * 24 * 60 * 60 * 1000 : 0
  const run = db.transaction(() => {
    const expired = db
      .prepare('SELECT id FROM archived_sessions WHERE started_at < ?')
      .all(cutoff) as Array<{ id: string }>
    for (const { id } of expired) {
      db.prepare(
        'DELETE FROM archive_events_fts WHERE rowid IN (SELECT id FROM archive_events WHERE session_id = ?)'
      ).run(id)
      db.prepare('DELETE FROM archived_sessions WHERE id = ?').run(id)
    }

    if (maxEventsPerSession > 0) {
      const heavy = db
        .prepare(
          `SELECT session_id AS id FROM archive_events
            GROUP BY session_id
           HAVING COUNT(*) > ?`
        )
        .all(maxEventsPerSession) as Array<{ id: string }>
      for (const { id } of heavy) {
        const overflow = db
          .prepare('SELECT id FROM archive_events WHERE session_id = ? ORDER BY seq ASC LIMIT ?')
          .all(id, 1000) as Array<{ id: number }>
        for (const event of overflow) {
          db.prepare('DELETE FROM archive_events_fts WHERE rowid = ?').run(event.id)
          db.prepare('DELETE FROM archive_events WHERE id = ?').run(event.id)
        }
        db.prepare(
          `UPDATE archived_sessions
              SET event_count = (SELECT COUNT(*) FROM archive_events WHERE session_id = ?)
            WHERE id = ?`
        ).run(id, id)
      }
    }
    return expired.length
  })
  return run()
}
