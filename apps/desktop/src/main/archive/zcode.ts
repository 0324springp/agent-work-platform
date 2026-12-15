import Database from 'better-sqlite3'
import type { ArchivedEvent, ArchivedSession } from '@awp/core'
import {
  parseZCodeSession,
  toRawPayload,
  type ZCodeMessageRow,
  type ZCodePartRow,
  type ZCodeSessionRow,
  type ZCodeUsage
} from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'
import type { ArchiveImportErrorReporter } from './opencode'

const log = createLogger('archive-zcode')

interface UsageRow {
  session_id: string
  input_tokens: number
  output_tokens: number
  cost: number
}

/**
 * ZCode 的本地库（~/.zcode/cli/db/db.sqlite）。
 * 结构接近 OpenCode：session / message / part + model_usage / session_entry。
 * 只读打开；不读凭据与会话运行时的敏感表。
 *
 * 失败边界与 OpenCode 一致：整库失败 → 文件级；单条消息 / 单个会话失败 → 跳过该条。
 */
export async function importZCodeDb(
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
      agentId: 'zcode',
      parserId: 'zcode',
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
        `SELECT id, directory, title, time_created, time_updated
           FROM session
          WHERE COALESCE(time_deleted, 0) = 0
          ORDER BY time_created ASC`
      )
      .all() as ZCodeSessionRow[]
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
      try {
        const messages = messageQuery.all(session.id) as ZCodeMessageRow[]
        const parsed = parseZCodeSession(
          session,
          messages,
          (messageId) => partQuery.all(messageId) as ZCodePartRow[],
          tokens.get(session.id) ?? null,
          (issue) => {
            onError?.({
              agentId: 'zcode',
              parserId: 'zcode',
              sourcePath: dbPath,
              kind: 'malformed-row',
              message: `会话 ${session.id}：${issue.message}`,
              line: issue.line
            })
          }
        )
        if (!parsed) continue

        const id = `zcode:${parsed.sourceId}`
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
          agentId: 'zcode',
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
          agentId: 'zcode',
          parserId: 'zcode',
          sourcePath: dbPath,
          kind: 'session-failed',
          message: `会话 ${session.id} 处理失败：${String(error)}`,
          line: null
        })
      }
    }

    log.info('ZCode 导入完成', { dbPath, sessions: imported })
    return imported
  } catch (error) {
    onError?.({
      agentId: 'zcode',
      parserId: 'zcode',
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

/** model_usage 表在旧版本里可能不存在，取不到就按 0 计 */
function loadUsage(db: Database.Database): {
  tokens: Map<string, ZCodeUsage>
} {
  const tokens = new Map<string, ZCodeUsage>()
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
