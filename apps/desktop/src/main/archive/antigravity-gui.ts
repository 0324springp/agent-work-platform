import Database from 'better-sqlite3'
import { basename } from 'node:path'
import type { ArchivedEvent, ArchivedSession } from '@awp/core'
import {
  parseAntigravityGuiSession,
  toRawPayload,
  type AntigravityGuiSessionRow,
  type AntigravityGuiStepRow
} from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'
import type { ArchiveImportErrorReporter } from './opencode'

const log = createLogger('archive-antigravity-gui')

interface RawStepRow {
  idx: number
  step_type: number
  status: number | null
  metadata: Buffer | null
  step_payload: Buffer | null
}

/**
 * Antigravity GUI 的本地库（~/.gemini/antigravity/conversations/*.db）。
 * 一个 db 一个会话，steps 表的 blob 是 protobuf（无公开 proto）。
 * 只读打开；解析逻辑在 @awp/parsers 的 parseAntigravityGuiSession。
 *
 * 失败边界与 ZCode 一致：整库失败 → 文件级；单步失败 → 跳过该步。
 */
export async function importAntigravityGuiDb(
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
      agentId: 'antigravity-gui',
      parserId: 'antigravity-gui',
      sourcePath: dbPath,
      kind: 'sqlite-open-failed',
      message: `数据库打不开：${String(error)}`,
      line: null
    })
    return 0
  }

  try {
    let session: AntigravityGuiSessionRow | null = null
    try {
      const row = db
        .prepare(
          `SELECT trajectory_id, cascade_id, trajectory_type, source
             FROM trajectory_meta
            LIMIT 1`
        )
        .get() as AntigravityGuiSessionRow | undefined
      session = row ?? { cascade_id: basename(dbPath, '.db') }
    } catch (error) {
      log.debug('Antigravity GUI trajectory_meta 读取失败，用文件名兜底', {
        error: String(error)
      })
      session = { cascade_id: basename(dbPath, '.db') }
    }

    const rawSteps = db
      .prepare(
        `SELECT idx, step_type, status, metadata, step_payload
           FROM steps
          ORDER BY idx ASC`
      )
      .all() as RawStepRow[]
    const steps: AntigravityGuiStepRow[] = rawSteps.map((row) => ({
      idx: row.idx,
      step_type: row.step_type,
      status: row.status,
      metadata: row.metadata ? row.metadata.toString('base64') : null,
      step_payload: row.step_payload ? row.step_payload.toString('base64') : null
    }))

    let parsed
    try {
      parsed = parseAntigravityGuiSession(session, steps, {
        onIssue: (issue) => {
          onError?.({
            agentId: 'antigravity-gui',
            parserId: 'antigravity-gui',
            sourcePath: dbPath,
            kind: 'malformed-row',
            message: `步骤 ${issue.line ?? '?'}：${issue.message}`,
            line: issue.line
          })
        }
      })
    } catch (error) {
      onError?.({
        agentId: 'antigravity-gui',
        parserId: 'antigravity-gui',
        sourcePath: dbPath,
        kind: 'session-failed',
        message: `会话解析失败：${String(error)}`,
        line: null
      })
      return 0
    }
    if (!parsed) return 0

    const id = `antigravity-gui:${parsed.sourceId ?? basename(dbPath, '.db')}`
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
      agentId: 'antigravity-gui',
      workspaceId,
      title: parsed.title,
      cwd: parsed.cwd,
      sourcePath: `${dbPath}#${parsed.sourceId ?? basename(dbPath, '.db')}`,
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
    log.info('Antigravity GUI 导入完成', { dbPath, events: events.length })
    return 1
  } catch (error) {
    onError?.({
      agentId: 'antigravity-gui',
      parserId: 'antigravity-gui',
      sourcePath: dbPath,
      kind: 'sqlite-read-failed',
      message: `读取 steps 失败：${String(error)}`,
      line: null
    })
    return 0
  } finally {
    db.close()
  }
}
