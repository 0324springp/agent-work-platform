import { detectEdit, type EditSignal } from '@awp/core'
import { createLogger } from '../logger'
import { getDb } from '../db'
import { upsertChangeSet } from '../db/change-repo'
import { getSetting, setSetting } from '../db/repositories'
import type { ParsedChanges, ParsedFile } from './git'

const log = createLogger('changes-archive')

export { detectEdit, extractPath } from '@awp/core'

/**
 * 把归档会话里记录到的文件改动汇入审阅队列。
 *
 * 这些是历史快照，没有可回滚的内容 patch，因此和 WorkBuddy 一样按只读展示，
 * 重点是让「这段对话动过哪些文件」能出现在同一个审阅队列里。
 */
export async function importArchiveChanges(archiveSessionId: string): Promise<number> {
  const db = getDb()
  const archive = db
    .prepare(
      'SELECT id, agent_id, title, cwd, started_at, ended_at FROM archived_sessions WHERE id = ?'
    )
    .get(archiveSessionId) as
    | {
        id: string
        agent_id: string
        title: string
        cwd: string | null
        started_at: number
        ended_at: number | null
      }
    | undefined
  if (!archive) return 0

  const rows = db
    .prepare(
      'SELECT type, tool_name, text, payload_raw FROM archive_events WHERE session_id = ? ORDER BY seq ASC'
    )
    .all(archiveSessionId) as Array<{
    type: string
    tool_name: string | null
    text: string
    payload_raw: string | null
  }>
  if (rows.length === 0) return 0

  const byPath = new Map<string, EditSignal>()
  for (const row of rows) {
    const signal = detectEdit({
      type: row.type,
      toolName: row.tool_name,
      text: row.text,
      payloadRaw: row.payload_raw
    })
    if (!signal) continue
    const existing = byPath.get(signal.path)
    // 同一文件多次改动时保留最后一次的状态
    if (!existing || existing.status === 'modified') byPath.set(signal.path, signal)
  }
  if (byPath.size === 0) return 0

  const files: ParsedFile[] = [...byPath.entries()].map(([path, signal]) => ({
    path,
    oldPath: null,
    status: signal.status,
    additions: 0,
    deletions: 0,
    patch: null,
    hunks: [],
    binary: false
  }))

  const parsed: ParsedChanges = {
    files,
    additions: 0,
    deletions: 0
  }

  upsertChangeSet({
    id: 'arc:' + archive.id,
    sessionId: null,
    archiveSessionId: archive.id,
    agentId: archive.agent_id,
    workspaceId: null,
    repoRoot: '',
    cwd: archive.cwd ?? '',
    source: 'archive',
    baseRef: null,
    title: archive.title,
    now: archive.started_at,
    changes: parsed
  })
  log.info('归档改动汇入审阅队列', {
    archiveSessionId: archive.id,
    files: files.length
  })
  return files.length
}

/** 已扫描过的归档会话 id（避免每次导入都重扫全库事件） */
const SCANNED_KEY = 'archive.changeScanned'

function readScanned(): Set<string> {
  const raw = getSetting(SCANNED_KEY)
  if (!raw) return new Set()
  try {
    const parsed = JSON.parse(raw) as unknown
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function writeScanned(ids: Set<string>): void {
  setSetting(SCANNED_KEY, JSON.stringify([...ids]))
}

/**
 * 批量把归档会话里的文件改动汇入审阅队列。
 *
 * 归档导入是增量的：没变化的会话文件会被跳过，importArchiveChanges 不会执行。
 * 所以这里单独扫一遍「还没处理过」的归档会话，把改动补进审阅队列。
 */
export async function importAllArchiveChanges(limit = 500): Promise<number> {
  const db = getDb()
  const scanned = readScanned()
  const rows = db
    .prepare(
      "SELECT id FROM archived_sessions WHERE id NOT LIKE 'workbuddy:%' ORDER BY started_at DESC LIMIT ?"
    )
    .all(limit) as Array<{ id: string }>

  let processed = 0
  for (const row of rows) {
    if (scanned.has(row.id)) continue
    scanned.add(row.id)
    try {
      await importArchiveChanges(row.id)
      processed += 1
    } catch (error) {
      log.debug('归档改动扫描失败', { archiveSessionId: row.id, error: String(error) })
    }
  }
  writeScanned(scanned)
  if (processed > 0) log.info('归档改动扫描完成', { processed })
  return processed
}