import type { ChangeFile, ChangeHunk, ChangeReviewStatus, ChangeSet } from '@awp/core'
import { getDb } from './index'
import type { ParsedChanges } from '../changes/git'
import { hunksToJson } from '../changes/git'

interface ChangeSetRow {
  id: string
  session_id: string | null
  archive_session_id: string | null
  agent_id: string
  workspace_id: string | null
  repo_root: string
  cwd: string
  source: ChangeSet['source']
  base_ref: string | null
  created_at: number
  last_active_at: number
  files_count: number
  additions: number
  deletions: number
  session_title: string | null
  title: string | null
}

interface ChangeFileRow {
  id: number
  change_set_id: string
  path: string
  old_path: string | null
  status: ChangeFile['status']
  additions: number
  deletions: number
  patch: string | null
  hunks_json: string
  reviewed: ChangeReviewStatus
  updated_at: number
}

function toSet(row: ChangeSetRow): ChangeSet {
  return {
    id: row.id,
    sessionId: row.session_id,
    archiveSessionId: row.archive_session_id,
    agentId: row.agent_id,
    workspaceId: row.workspace_id,
    sessionTitle: row.session_title ?? row.title ?? row.id,
    repoRoot: row.repo_root,
    cwd: row.cwd,
    source: row.source,
    baseRef: row.base_ref,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
    filesCount: row.files_count,
    additions: row.additions,
    deletions: row.deletions
  }
}

function parseHunks(raw: string): ChangeHunk[] {
  try {
    const parsed = JSON.parse(raw) as ChangeHunk[]
    if (!Array.isArray(parsed)) return []
    return parsed.map((hunk, index) => ({
      index: typeof hunk.index === 'number' ? hunk.index : index,
      header: String(hunk.header ?? ''),
      additions: Number(hunk.additions) || 0,
      deletions: Number(hunk.deletions) || 0,
      status: hunk.status ?? 'pending'
    }))
  } catch {
    return []
  }
}

function toFile(row: ChangeFileRow): ChangeFile {
  return {
    id: row.id,
    changeSetId: row.change_set_id,
    path: row.path,
    oldPath: row.old_path,
    status: row.status,
    additions: row.additions,
    deletions: row.deletions,
    patch: row.patch,
    hunks: parseHunks(row.hunks_json),
    reviewed: row.reviewed,
    updatedAt: row.updated_at
  }
}

export interface BaselineRow {
  sessionId: string
  repoRoot: string
  baseRef: string
  baseCommit: string | null
  untracked: unknown
  createdAt: number
}

export function saveBaseline(input: BaselineRow): void {
  getDb()
    .prepare(
      `INSERT INTO change_baselines
         (session_id, repo_root, base_ref, base_commit, baseline_untracked, created_at)
       VALUES (@sessionId, @repoRoot, @baseRef, @baseCommit, @untracked, @createdAt)
       ON CONFLICT(session_id) DO UPDATE SET
         repo_root = excluded.repo_root,
         base_ref = excluded.base_ref,
         base_commit = excluded.base_commit,
         baseline_untracked = excluded.baseline_untracked,
         created_at = excluded.created_at`
    )
    .run({ ...input, untracked: JSON.stringify(input.untracked) })
}

export function getBaseline(sessionId: string): BaselineRow | null {
  const row = getDb()
    .prepare('SELECT * FROM change_baselines WHERE session_id = ?')
    .get(sessionId) as
    | {
        session_id: string
        repo_root: string
        base_ref: string
        base_commit: string | null
        baseline_untracked: string
        created_at: number
      }
    | undefined
  if (!row) return null
  let untracked: unknown = []
  try {
    untracked = JSON.parse(row.baseline_untracked)
  } catch {
    untracked = []
  }
  return {
    sessionId: row.session_id,
    repoRoot: row.repo_root,
    baseRef: row.base_ref,
    baseCommit: row.base_commit,
    untracked,
    createdAt: row.created_at
  }
}

export function deleteBaseline(sessionId: string): void {
  getDb().prepare('DELETE FROM change_baselines WHERE session_id = ?').run(sessionId)
}

/** 列出全部会话基线，供保留策略扫描；不参与运行时改动计算 */
export function listBaselines(): BaselineRow[] {
  const rows = getDb().prepare('SELECT * FROM change_baselines').all() as {
    session_id: string
    repo_root: string
    base_ref: string
    base_commit: string | null
    baseline_untracked: string
    created_at: number
  }[]
  return rows.map((row) => {
    let untracked: unknown = []
    try {
      untracked = JSON.parse(row.baseline_untracked)
    } catch {
      untracked = []
    }
    return {
      sessionId: row.session_id,
      repoRoot: row.repo_root,
      baseRef: row.base_ref,
      baseCommit: row.base_commit,
      untracked,
      createdAt: row.created_at
    }
  })
}

export function upsertChangeSet(input: {
  id: string
  sessionId: string | null
  archiveSessionId?: string | null
  agentId: string
  workspaceId: string | null
  repoRoot: string
  cwd: string
  source: ChangeSet['source']
  baseRef: string | null
  title?: string | null
  now?: number
  changes: ParsedChanges
}): ChangeSet {
  const db = getDb()
  const now = input.now ?? Date.now()
  const existing = db
    .prepare('SELECT * FROM change_sets WHERE id = ?')
    .get(input.id) as ChangeSetRow | undefined
  const previousFiles = new Map<string, ChangeFileRow>()
  if (existing) {
    const rows = db
      .prepare('SELECT * FROM change_files WHERE change_set_id = ?')
      .all(input.id) as ChangeFileRow[]
    for (const row of rows) previousFiles.set(row.path, row)
  }

  db.prepare(
    `INSERT INTO change_sets
       (id, session_id, archive_session_id, agent_id, workspace_id, repo_root, cwd,
        source, base_ref, title, created_at, last_active_at, files_count, additions, deletions)
     VALUES (@id, @sessionId, @archiveSessionId, @agentId, @workspaceId, @repoRoot, @cwd,
             @source, @baseRef, @title, @createdAt, @lastActiveAt, @filesCount, @additions, @deletions)
     ON CONFLICT(id) DO UPDATE SET
       last_active_at = excluded.last_active_at,
       files_count = excluded.files_count,
       additions = excluded.additions,
       deletions = excluded.deletions,
       base_ref = excluded.base_ref,
       repo_root = excluded.repo_root,
       title = excluded.title`
  ).run({
    id: input.id,
    sessionId: input.sessionId,
    archiveSessionId: input.archiveSessionId ?? null,
    agentId: input.agentId,
    workspaceId: input.workspaceId,
    repoRoot: input.repoRoot,
    cwd: input.cwd,
    source: input.source,
    baseRef: input.baseRef,
    title: input.title ?? null,
    createdAt: existing?.created_at ?? now,
    lastActiveAt: now,
    filesCount: input.changes.files.length,
    additions: input.changes.additions,
    deletions: input.changes.deletions
  })

  const keep = new Set<string>()
  for (const file of input.changes.files) {
    keep.add(file.path)
    const prev = previousFiles.get(file.path)
    const patchUnchanged = prev && prev.patch === file.patch
    const hunks = hunksToJson(file.hunks)
    const hunksJson = patchUnchanged && prev ? prev.hunks_json : JSON.stringify(hunks)
    const reviewed = patchUnchanged && prev ? prev.reviewed : 'pending'
    db.prepare(
      `INSERT INTO change_files
         (change_set_id, path, old_path, status, additions, deletions, patch, hunks_json,
          reviewed, updated_at)
       VALUES (@changeSetId, @path, @oldPath, @status, @additions, @deletions, @patch,
               @hunksJson, @reviewed, @updatedAt)
       ON CONFLICT(change_set_id, path) DO UPDATE SET
         old_path = excluded.old_path,
         status = excluded.status,
         additions = excluded.additions,
         deletions = excluded.deletions,
         patch = excluded.patch,
         hunks_json = excluded.hunks_json,
         reviewed = excluded.reviewed,
         updated_at = excluded.updated_at`
    ).run({
      changeSetId: input.id,
      path: file.path,
      oldPath: file.oldPath,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: file.patch,
      hunksJson,
      reviewed,
      updatedAt: now
    })
  }

  for (const row of previousFiles.values()) {
    if (keep.has(row.path)) continue
    db.prepare('DELETE FROM change_files WHERE id = ?').run(row.id)
  }

  return getChangeSet(input.id)!.set
}

export function listChangeSets(limit = 100): ChangeSet[] {
  const rows = getDb()
    .prepare(
      `SELECT c.*, COALESCE(s.title, a.title) AS session_title
         FROM change_sets c
         LEFT JOIN sessions s ON s.id = c.session_id
         LEFT JOIN archived_sessions a ON a.id = c.archive_session_id
        ORDER BY c.last_active_at DESC
        LIMIT ?`
    )
    .all(limit) as ChangeSetRow[]
  return rows.map(toSet)
}

export function getChangeSet(id: string): { set: ChangeSet; files: ChangeFile[] } | null {
  const row = getDb()
    .prepare(
      `SELECT c.*, COALESCE(s.title, a.title) AS session_title
         FROM change_sets c
         LEFT JOIN sessions s ON s.id = c.session_id
         LEFT JOIN archived_sessions a ON a.id = c.archive_session_id
        WHERE c.id = ?`
    )
    .get(id) as ChangeSetRow | undefined
  if (!row) return null
  const files = getDb()
    .prepare('SELECT * FROM change_files WHERE change_set_id = ? ORDER BY path ASC')
    .all(id) as ChangeFileRow[]
  return { set: toSet(row), files: files.map(toFile) }
}

export function getChangeFile(id: number): ChangeFile | null {
  const row = getDb().prepare('SELECT * FROM change_files WHERE id = ?').get(id) as
    | ChangeFileRow
    | undefined
  return row ? toFile(row) : null
}

export function getChangeSetForFile(fileId: number): ChangeSet | null {
  const row = getDb()
    .prepare(
      `SELECT c.*, COALESCE(s.title, a.title) AS session_title
         FROM change_sets c
         JOIN change_files f ON f.change_set_id = c.id
         LEFT JOIN sessions s ON s.id = c.session_id
         LEFT JOIN archived_sessions a ON a.id = c.archive_session_id
        WHERE f.id = ?`
    )
    .get(fileId) as ChangeSetRow | undefined
  return row ? toSet(row) : null
}

export function updateFileReview(
  fileId: number,
  reviewed: ChangeReviewStatus,
  hunks?: ChangeHunk[]
): void {
  const db = getDb()
  if (hunks) {
    db.prepare(
      'UPDATE change_files SET reviewed = ?, hunks_json = ?, updated_at = ? WHERE id = ?'
    ).run(reviewed, JSON.stringify(hunks), Date.now(), fileId)
  } else {
    db.prepare('UPDATE change_files SET reviewed = ?, updated_at = ? WHERE id = ?').run(
      reviewed,
      Date.now(),
      fileId
    )
  }
}

export function deleteChangeSetForSession(sessionId: string): void {
  getDb().prepare('DELETE FROM change_sets WHERE session_id = ?').run(sessionId)
}
