import Database from 'better-sqlite3'
import type { ArchivedEvent, ArchivedSession } from '@awp/core'
import {
  parseOpenCodeSession,
  toRawPayload,
  type OpenCodeMessageRow,
  type OpenCodeSessionRow
} from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'

const log = createLogger('archive-opencode')

/** 文件级失败的回调（由导入器统一记录） */
export type ArchiveImportErrorReporter = (error: {
  agentId: string
  parserId: string | null
  sourcePath: string
  kind: string
  message: string
  line: number | null
}) => void

/**
 * OpenCode 的本地库（~/.local/share/opencode/opencode.db）。
 * v2 使用 session_v2 + session_message；只读打开，不碰凭据表。
 *
 * 失败边界（与 JSONL 那 8 类 Agent 同一套语义）：
 *   · 整库打不开      → 文件级失败，这个 Agent 本次不导入；
 *   · 单条消息坏 JSON → 跳过该条，其余消息照常解析；
 *   · 单个会话出错    → 跳过该会话，其余会话照常导入。
 */
export async function importOpenCodeDb(
  dbPath: string,
  dbStat: { mtime: number; size: number },
  now = Date.now(),
  onError?: ArchiveImportErrorReporter
): Promise<number> {
  let db: Database.Database
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true })
  } catch (error) {
    onError?.({
      agentId: 'opencode',
      parserId: 'opencode',
      sourcePath: dbPath,
      kind: 'sqlite-open-failed',
      message: `数据库打不开：${String(error)}`,
      line: null
    })
    return 0
  }

  try {
    const sessions = db
      .prepare(
        `SELECT id, directory, title, model, cost, tokens_input, tokens_output,
                time_created, time_updated
           FROM session_v2
          ORDER BY time_created ASC`
      )
      .all() as OpenCodeSessionRow[]
    const messageQuery = db.prepare(
      `SELECT type, seq, time_created, data
         FROM session_message
        WHERE session_id = ?
        ORDER BY seq ASC`
    )

    let imported = 0
    for (const session of sessions) {
      try {
        const messages = messageQuery.all(session.id) as OpenCodeMessageRow[]
        const parsed = parseOpenCodeSession(session, messages, (issue) => {
          onError?.({
            agentId: 'opencode',
            parserId: 'opencode',
            sourcePath: dbPath,
            kind: 'malformed-row',
            message: `会话 ${session.id}：${issue.message}`,
            line: issue.line
          })
        })
        if (!parsed) continue

        const id = `opencode:${parsed.sourceId}`
        const workspaceId = parsed.cwd ? ensureWorkspaceByPath(parsed.cwd).id : null
        const events: Array<Omit<ArchivedEvent, 'id'>> = parsed.events.map((event) => ({
          sessionId: id,
          seq: event.seq,
          ts: event.ts,
          type: event.type,
          role: event.role ?? null,
          text: event.text,
          toolName: event.toolName ?? null,
          payloadRaw: toRawPayload(event.payloadRaw)
        }))

        const record: ArchivedSession = {
          id,
          agentId: 'opencode',
          workspaceId,
          title: parsed.title,
          cwd: parsed.cwd,
          sourcePath: `${dbPath}#${parsed.sourceId}`,
          sourceKind: 'sqlite',
          model: parsed.model,
          startedAt: parsed.startedAt,
          endedAt: parsed.endedAt,
          messageCount: parsed.messageCount,
          eventCount: events.length,
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
          cost: parsed.cost,
          bytes: dbStat.size,
          mtime: dbStat.mtime,
          importedAt: now
        }

        upsertArchivedSession(record)
        replaceArchiveEvents(id, events)
        imported += 1
      } catch (error) {
        onError?.({
          agentId: 'opencode',
          parserId: 'opencode',
          sourcePath: dbPath,
          kind: 'session-failed',
          message: `会话 ${session.id} 处理失败：${String(error)}`,
          line: null
        })
      }
    }

    log.info('OpenCode 导入完成', { dbPath, sessions: imported })
    return imported
  } catch (error) {
    onError?.({
      agentId: 'opencode',
      parserId: 'opencode',
      sourcePath: dbPath,
      kind: 'sqlite-read-failed',
      message: `读取会话列表失败：${String(error)}`,
      line: null
    })
    return 0
  } finally {
    db.close()
  }
}
