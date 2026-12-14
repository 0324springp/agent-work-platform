import { getDb } from './index'
import type { SnapshotEntry } from '../changes/snapshot'

/**
 * 非 Git 工作区的内容快照。
 *
 * 只有文件清单（size + mtime）时，我们只知道「哪个文件变了」，
 * 既看不到改了什么，也无法回滚。存下文本内容后才算真正闭环。
 */
export interface SnapshotFile {
  path: string
  size: number
  mtime: number
  content: string | null
}

export function saveSnapshotFiles(
  sessionId: string,
  entries: SnapshotEntry[],
  contents: Map<string, string>
): void {
  const db = getDb()
  const insert = db.prepare(
    `INSERT INTO change_snapshot_files (session_id, path, size, mtime, content)
     VALUES (@sessionId, @path, @size, @mtime, @content)
     ON CONFLICT(session_id, path) DO UPDATE SET
       size = excluded.size,
       mtime = excluded.mtime,
       content = excluded.content`
  )
  const run = db.transaction(() => {
    for (const entry of entries) {
      insert.run({
        sessionId,
        path: entry.path,
        size: entry.size,
        mtime: entry.mtime,
        content: contents.get(entry.path) ?? null
      })
    }
  })
  run()
}

/** 读回快照：文件清单 + 文本内容 */
export function loadSnapshotFiles(sessionId: string): {
  entries: SnapshotEntry[]
  contents: Map<string, string>
} {
  const rows = getDb()
    .prepare('SELECT path, size, mtime, content FROM change_snapshot_files WHERE session_id = ?')
    .all(sessionId) as Array<{ path: string; size: number; mtime: number; content: string | null }>
  const entries: SnapshotEntry[] = []
  const contents = new Map<string, string>()
  for (const row of rows) {
    entries.push({ path: row.path, size: row.size, mtime: row.mtime })
    if (row.content !== null) contents.set(row.path, row.content)
  }
  return { entries, contents }
}

/** 取单个文件的基线内容；null 表示基线时没有内容快照 */
export function loadSnapshotContent(
  sessionId: string,
  path: string
): string | null | undefined {
  const row = getDb()
    .prepare(
      'SELECT content FROM change_snapshot_files WHERE session_id = ? AND path = ?'
    )
    .get(sessionId, path) as { content: string | null } | undefined
  if (!row) return undefined
  return row.content
}

export function deleteSnapshotFiles(sessionId: string): void {
  getDb().prepare('DELETE FROM change_snapshot_files WHERE session_id = ?').run(sessionId)
}