import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import type { ArchivedEvent, ArchivedSession } from '@awp/core'
import {
  parseMiniMaxGuiSession,
  toRawPayload,
  type MiniMaxGuiMessageRow,
  type MiniMaxGuiSessionRow,
  type MiniMaxGuiUsage
} from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'
import type { ArchiveImportErrorReporter } from './opencode'
import { resolveMiniMaxSessionOwner } from './ownership'

const log = createLogger('archive-minimax-code-gui')

interface UsageAggregateRow {
  input_tokens: number
  output_tokens: number
  cost_usd: number
  requests: number
}

interface ModelRow {
  model: string | null
}

/**
 * MiniMax Code 桌面端的本地库（~/.minimax/v2/sqlite/runtime-state.sqlite）。
 * 只读打开；只读会话、消息、token 用量三张表，不碰凭据 / 偏好等其它表。
 *
 * 归属划分（接管已下线的 minimax-code 条目后重算，判定依据见 ./ownership.ts）：
 * 同一会话只要 ~/.minimax/v2/sessions/<history_relative_dir>/messages.jsonl 存在，
 * 就由同一条目下的 JSONL 源（parser: minimax-code-gui-jsonl）归档 —— JSONL 里事件更全
 * （工具结果、思考、用量与成本），这里跳过，避免同一会话在历史里出现两份。
 * 只负责 JSONL 目录里没有对应文件的会话（例如只有桌面端库有记录的会话）。
 *
 * 失败边界与 ZCode 一致：整库失败 → 文件级；单条消息 / 单个会话失败 → 跳过该条。
 */
export async function importMiniMaxGuiDb(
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
      agentId: 'minimax-code-gui',
      parserId: 'minimax-code-gui',
      sourcePath: dbPath,
      kind: 'sqlite-open-failed',
      message: `数据库打不开：${String(error)}`,
      line: null
    })
    return 0
  }

  try {
    // 会话类型：conversation 是主对话，task 是同一产品的子任务会话。
    // 接管后的 JSONL 源两类都收（与原 minimax-code 条目一致），SQLite 兜底也要一样，
    // 否则只有桌面端库里留了记录的子任务会话会被漏掉。
    const sessions = db
      .prepare(
        `SELECT session_id, title, workspace_dir, created_at_ms, updated_at_ms,
                session_kind, session_type, visibility, archived, history_relative_dir
           FROM local_runtime_sessions
          WHERE COALESCE(archived, 0) = 0
            AND COALESCE(visibility, 'visible') != 'hidden'
            AND COALESCE(session_kind, 'conversation') IN ('conversation', 'task')
          ORDER BY created_at_ms ASC`
      )
      .all() as MiniMaxGuiSessionRow[]
    const messageQuery = db.prepare(
      `SELECT id, session_id, msg_id, role, created_at_ms, data_json, source
         FROM local_runtime_message_rows
        WHERE session_id = ?
        ORDER BY id ASC`
    )
    const usageQuery = db.prepare(
      `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cost_usd), 0) AS cost_usd,
              COUNT(*) AS requests
         FROM local_runtime_token_usage
        WHERE session_id = ?`
    )
    const modelQuery = db.prepare(
      `SELECT model
         FROM local_runtime_token_usage
        WHERE session_id = ? AND model IS NOT NULL AND model != ''
        ORDER BY ts DESC, id DESC
        LIMIT 1`
    )

    let imported = 0
    let skippedOwned = 0
    for (const session of sessions) {
      try {
        // 归属判定：已有 messages.jsonl 的会话归 JSONL 源，这里跳过（不重复归档）
        const owner = resolveMiniMaxSessionOwner(
          dbPath,
          session.history_relative_dir,
          existsSync
        )
        if (owner === 'jsonl') {
          skippedOwned += 1
          continue
        }

        const messages = messageQuery.all(session.session_id) as MiniMaxGuiMessageRow[]
        const aggregate = usageQuery.get(session.session_id) as
          | UsageAggregateRow
          | undefined
        const modelRow = modelQuery.get(session.session_id) as ModelRow | undefined
        const usage: MiniMaxGuiUsage | null =
          aggregate && aggregate.requests > 0
            ? {
                model: modelRow?.model?.trim() || null,
                inputTokens: aggregate.input_tokens || 0,
                outputTokens: aggregate.output_tokens || 0,
                cost: aggregate.cost_usd ?? 0
              }
            : null

        const parsed = parseMiniMaxGuiSession(session, messages, usage, {
          onIssue: (issue) => {
            onError?.({
              agentId: 'minimax-code-gui',
              parserId: 'minimax-code-gui',
              sourcePath: dbPath,
              kind: 'malformed-row',
              message: `会话 ${session.session_id}：${issue.message}`,
              line: issue.line
            })
          }
        })
        if (!parsed) continue

        const id = `minimax-code-gui:${parsed.sourceId ?? session.session_id}`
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
          agentId: 'minimax-code-gui',
          workspaceId,
          title: parsed.title,
          cwd: parsed.cwd,
          sourcePath: `${dbPath}#${parsed.sourceId ?? session.session_id}`,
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
          agentId: 'minimax-code-gui',
          parserId: 'minimax-code-gui',
          sourcePath: dbPath,
          kind: 'session-failed',
          message: `会话 ${session.session_id} 处理失败：${String(error)}`,
          line: null
        })
      }
    }

    log.info('MiniMax Code GUI 导入完成', {
      dbPath,
      sessions: imported,
      skippedOwned
    })
    return imported
  } catch (error) {
    onError?.({
      agentId: 'minimax-code-gui',
      parserId: 'minimax-code-gui',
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
