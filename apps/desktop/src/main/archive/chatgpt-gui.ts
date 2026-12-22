import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchivedEvent, ArchivedSession } from '@awp/core'
import {
  parseChatGptGuiSession,
  toRawPayload,
  type ChatGptGuiItemRow,
  type ChatGptGuiThreadRow
} from '@awp/parsers'
import { createLogger } from '../logger'
import { replaceArchiveEvents, upsertArchivedSession } from '../db/archive-repo'
import { ensureWorkspaceByPath } from '../db/repositories'
import type { ArchiveImportErrorReporter } from './opencode'

const log = createLogger('archive-chatgpt-gui')

/** 去掉 Windows 长路径前缀 \\?\ */
function stripLongPathPrefix(value: string): string {
  return value.replace(/^\\\\\?\\/, '')
}

/** 已有本地 rollout 文件的线程归 codex / chatgpt JSONL 条目所有 */
function hasLocalRollout(thread: ChatGptGuiThreadRow): boolean {
  const raw = thread.rollout_path?.trim()
  if (!raw) return false
  const path = stripLongPathPrefix(raw)
  if (existsSync(path)) return true
  if (existsSync(`${path}.zst`)) return true
  return existsSync(path.replace(/\.jsonl$/i, '.jsonl.zst'))
}

/**
 * ChatGPT 桌面端（Microsoft Store 包 OpenAI.Codex）的本地库。
 * 主文件 ~/.codex/state_5.sqlite（threads），伴随只读打开 ~/.codex/thread_history_1.sqlite（thread_items）。
 *
 * 归属划分：只取 originator = 'Codex Desktop' 且本地没有 rollout 文件的线程；
 * 已有 rollout（.jsonl / .jsonl.zst）的线程归 codex / chatgpt 条目所有，这里跳过避免重复。
 * 只读打开，失败边界与 ZCode 一致。
 */
export async function importChatGptGuiDb(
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
      agentId: 'chatgpt-gui',
      parserId: 'chatgpt-gui',
      sourcePath: dbPath,
      kind: 'sqlite-open-failed',
      message: `数据库打不开：${String(error)}`,
      line: null
    })
    return 0
  }

  let historyDb: Database.Database | null = null
  try {
    const historyPath = join(dirname(dbPath), 'thread_history_1.sqlite')
    if (existsSync(historyPath)) {
      try {
        historyDb = new Database(historyPath, { readonly: true, fileMustExist: true })
      } catch (error) {
        onError?.({
          agentId: 'chatgpt-gui',
          parserId: 'chatgpt-gui',
          sourcePath: historyPath,
          kind: 'sqlite-open-failed',
          message: `伴随库打不开：${String(error)}`,
          line: null
        })
      }
    } else {
      log.debug('thread_history_1.sqlite 不存在，只读不到消息内容', { historyPath })
    }

    const threads = db
      .prepare(
        `SELECT id, title, cwd, model, rollout_path, originator, created_at, updated_at, archived
           FROM threads
          WHERE originator = 'Codex Desktop'
          ORDER BY created_at ASC`
      )
      .all() as ChatGptGuiThreadRow[]
    const itemQuery = historyDb?.prepare(
      `SELECT thread_id, item_id, rollout_ordinal, created_at_ms, item_type, item_json
         FROM thread_items
        WHERE thread_id = ?
        ORDER BY rollout_ordinal ASC, created_at_ms ASC, item_id ASC`
    )

    let imported = 0
    let skippedOwned = 0
    for (const thread of threads) {
      try {
        // 已归档线程由既有 chatgpt 条目的 archived_sessions 源覆盖
        if (thread.archived === 1 || hasLocalRollout(thread)) {
          skippedOwned += 1
          continue
        }
        if (!itemQuery) continue

        const items = itemQuery.all(thread.id) as ChatGptGuiItemRow[]
        const parsed = parseChatGptGuiSession(thread, items, {
          onIssue: (issue) => {
            onError?.({
              agentId: 'chatgpt-gui',
              parserId: 'chatgpt-gui',
              sourcePath: dbPath,
              kind: 'malformed-row',
              message: `线程 ${thread.id}：${issue.message}`,
              line: issue.line
            })
          }
        })
        if (!parsed) continue

        const id = `chatgpt-gui:${parsed.sourceId ?? thread.id}`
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
          agentId: 'chatgpt-gui',
          workspaceId,
          title: parsed.title,
          cwd: parsed.cwd,
          sourcePath: `${dbPath}#${parsed.sourceId ?? thread.id}`,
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
          agentId: 'chatgpt-gui',
          parserId: 'chatgpt-gui',
          sourcePath: dbPath,
          kind: 'session-failed',
          message: `线程 ${thread.id} 处理失败：${String(error)}`,
          line: null
        })
      }
    }

    log.info('ChatGPT GUI 导入完成', { dbPath, sessions: imported, skippedOwned })
    return imported
  } catch (error) {
    onError?.({
      agentId: 'chatgpt-gui',
      parserId: 'chatgpt-gui',
      sourcePath: dbPath,
      kind: 'sqlite-read-failed',
      message: `读取线程列表失败：${String(error)}`,
      line: null
    })
    return 0
  } finally {
    db.close()
    historyDb?.close()
  }
}
