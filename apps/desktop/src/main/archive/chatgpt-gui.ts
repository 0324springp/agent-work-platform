import Database from 'better-sqlite3'
import { existsSync, readdirSync, type Dirent } from 'node:fs'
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
import { resolveChatGptThreadOwner, rolloutThreadIdFromFileName } from './ownership'

const log = createLogger('archive-chatgpt-gui')

/**
 * 收集 ~/.codex 下所有 rollout 文件名里的线程 id。
 *
 * 线程自己记的 rollout_path 可能是空的或过期的（本机实测：桌面端线程记的是
 * .jsonl，实际落盘是同名的 .jsonl.zst），所以再扫一遍文件名里的线程 id，
 * 判定「这个线程本地到底有没有 rollout 文件」时两边都算。
 */
function collectRolloutThreadIds(codexRoot: string): Set<string> {
  const ids = new Set<string>()
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      if (!/\.jsonl(?:\.zst|\.zstd)?$/i.test(entry.name)) continue
      const id = rolloutThreadIdFromFileName(entry.name)
      if (id) ids.add(id)
    }
  }
  walk(join(codexRoot, 'sessions'), 0)
  walk(join(codexRoot, 'archived_sessions'), 0)
  return ids
}

/**
 * ChatGPT 桌面端（Microsoft Store 包 OpenAI.Codex）的本地库。
 * 主文件 ~/.codex/state_5.sqlite（threads），伴随只读打开 ~/.codex/thread_history_1.sqlite（thread_items）。
 *
 * 归属划分（接管已下线的 chatgpt 条目后重算，判定依据见 ./ownership.ts）：
 * 只取 originator = 'Codex Desktop' 的线程；其中本地已有 rollout 文件的线程归 rollout
 * 源所有 —— 未压缩的 .jsonl 归 Codex CLI 条目（codex），压缩的 .jsonl.zst 归本条目的
 * chatgpt-gui-rollout 源 —— 这里跳过，避免同一段对话在历史里出现两份；
 * 本地没有 rollout 文件的线程才由 SQLite 源归档。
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

    // ~/.codex 下 rollout 文件名里的线程 id（判定线程本地有没有 rollout 文件）
    const rolloutThreadIds = collectRolloutThreadIds(dirname(dbPath))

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
        // 归属判定：本地已有 rollout 文件的线程归 rollout 源，这里跳过（不重复归档）
        const owner = resolveChatGptThreadOwner(thread, existsSync, rolloutThreadIds)
        if (owner === 'rollout') {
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
