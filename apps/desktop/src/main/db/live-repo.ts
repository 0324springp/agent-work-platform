import type { EventType } from '@awp/core'
import { getDb } from './index'

export interface LiveEvent {
  id: number
  sessionId: string
  seq: number
  ts: number
  type: EventType
  role: string | null
  text: string
  toolName: string | null
}

interface LiveEventRow {
  id: number
  session_id: string
  seq: number
  ts: number
  type: string
  role: string | null
  text: string
  tool_name: string | null
}

function toEvent(row: LiveEventRow): LiveEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    ts: row.ts,
    type: row.type as EventType,
    role: row.role,
    text: row.text,
    toolName: row.tool_name
  }
}

/**
 * 追加一条 live 事件。
 *
 * live 会话在跑的时候还没落盘，结构化事件（尤其是授权确认）
 * 先存在这里；等归档导入把同一段对话关联上之后，
 * 这条 live 会话就有了「归档孪生」，两边可以互相跳转。
 */
export function appendLiveEvent(input: {
  sessionId: string
  type: EventType
  role?: string | null
  text: string
  toolName?: string | null
  ts?: number
}): LiveEvent {
  const db = getDb()
  const seqRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM live_events WHERE session_id = ?')
    .get(input.sessionId) as { maxSeq: number }
  const seq = seqRow.maxSeq + 1
  const ts = input.ts ?? Date.now()

  const result = db
    .prepare(
      `INSERT INTO live_events (session_id, seq, ts, type, role, text, tool_name)
       VALUES (@sessionId, @seq, @ts, @type, @role, @text, @toolName)`
    )
    .run({
      sessionId: input.sessionId,
      seq,
      ts,
      type: input.type,
      role: input.role ?? null,
      text: input.text,
      toolName: input.toolName ?? null
    })

  return {
    id: Number(result.lastInsertRowid),
    sessionId: input.sessionId,
    seq,
    ts,
    type: input.type,
    role: input.role ?? null,
    text: input.text,
    toolName: input.toolName ?? null
  }
}

export function listLiveEvents(sessionId: string, limit = 500): LiveEvent[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM live_events
        WHERE session_id = ?
        ORDER BY seq ASC
        LIMIT ?`
    )
    .all(sessionId, limit) as LiveEventRow[]
  return rows.map(toEvent)
}

export function countLiveEvents(sessionId: string): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS n FROM live_events WHERE session_id = ?')
    .get(sessionId) as { n: number }
  return row.n
}

export function deleteLiveEvents(sessionId: string): void {
  getDb().prepare('DELETE FROM live_events WHERE session_id = ?').run(sessionId)
}