import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { SessionRecord, SessionStatus, WorkspaceRecord } from '@awp/core'
import { getDb } from './index'

interface WorkspaceRow {
  id: string
  name: string
  path: string
  is_git: number
  created_at: number
  last_opened_at: number
  origin: string
}

interface SessionRow {
  id: string
  agent_id: string
  workspace_id: string
  title: string
  mode: string
  status: string
  cwd: string
  argv: string
  created_at: number
  started_at: number | null
  ended_at: number | null
  settled_at: number | null
  exit_code: number | null
  last_active_at: number
  pid: number | null
  hwnd: number | null
  window_title: string | null
}

function toWorkspace(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    isGit: row.is_git === 1,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at
  }
}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    workspaceId: row.workspace_id,
    title: row.title,
    mode: row.mode as SessionRecord['mode'],
    status: row.status as SessionStatus,
    cwd: row.cwd,
    argv: JSON.parse(row.argv) as string[],
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    settledAt: row.settled_at,
    exitCode: row.exit_code,
    lastActiveAt: row.last_active_at,
    pid: row.pid,
    hwnd: row.hwnd,
    windowTitle: row.window_title
  }
}

/* ------------------------------- workspaces ------------------------------ */

export function listWorkspaces(): WorkspaceRecord[] {
  const rows = getDb()
    .prepare("SELECT * FROM workspaces WHERE origin = 'user' ORDER BY last_opened_at DESC")
    .all() as WorkspaceRow[]
  return rows.map(toWorkspace)
}

export function getWorkspace(id: string): WorkspaceRecord | null {
  const row = getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined
  return row ? toWorkspace(row) : null
}

export function createWorkspace(input: { path: string; name?: string }): WorkspaceRecord {
  const abs = resolve(input.path)
  // 目录不存在就直接拒绝：路径拼错会让这个工作区下的所有会话在启动时失败
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`目录不存在：${abs}`)
  }
  // Windows 路径大小写不敏感，用 LOWER 比较，避免同一目录出现两条记录
  const existing = getDb()
    .prepare('SELECT * FROM workspaces WHERE LOWER(path) = LOWER(?)')
    .get(abs) as WorkspaceRow | undefined
  if (existing) {
    touchWorkspace(existing.id)
    // 用户主动添加同一路径时，把归档自动发现的工作区提升为可见
    getDb().prepare("UPDATE workspaces SET origin = 'user' WHERE id = ?").run(existing.id)
    return toWorkspace({ ...existing, last_opened_at: Date.now() })
  }
  const now = Date.now()
  const record: WorkspaceRecord = {
    id: randomUUID(),
    name: input.name?.trim() || basename(abs) || abs,
    path: abs,
    isGit: existsSync(join(abs, '.git')),
    createdAt: now,
    lastOpenedAt: now
  }
  getDb()
    .prepare(
      `INSERT INTO workspaces (id, name, path, is_git, created_at, last_opened_at, origin)
       VALUES (@id, @name, @path, @isGit, @createdAt, @lastOpenedAt, 'user')`
    )
    .run({ ...record, isGit: record.isGit ? 1 : 0 })
  return record
}

/**
 * 归档导入时使用：按路径复用工作区，但不更新 last_opened_at，
 * 避免每次增量导入都把左栏顺序打乱。
 */
export function ensureWorkspaceByPath(path: string): WorkspaceRecord {
  const abs = resolve(path)
  // 同样按大小写不敏感比较，避免归档导入产生重复工作区
  const existing = getDb()
    .prepare('SELECT * FROM workspaces WHERE LOWER(path) = LOWER(?)')
    .get(abs) as WorkspaceRow | undefined
  if (existing) return toWorkspace(existing)
  const now = Date.now()
  const record: WorkspaceRecord = {
    id: randomUUID(),
    name: basename(abs) || abs,
    path: abs,
    isGit: existsSync(join(abs, '.git')),
    createdAt: now,
    lastOpenedAt: now
  }
  getDb()
    .prepare(
      `INSERT INTO workspaces (id, name, path, is_git, created_at, last_opened_at, origin)
       VALUES (@id, @name, @path, @isGit, @createdAt, @lastOpenedAt, 'import')`
    )
    .run({ ...record, isGit: record.isGit ? 1 : 0 })
  return record
}

export function touchWorkspace(id: string): void {
  getDb().prepare('UPDATE workspaces SET last_opened_at = ? WHERE id = ?').run(Date.now(), id)
}

export function removeWorkspace(id: string): void {
  getDb().prepare('DELETE FROM workspaces WHERE id = ?').run(id)
}

/* -------------------------------- sessions ------------------------------- */

export function listSessions(): SessionRecord[] {
  const rows = getDb().prepare('SELECT * FROM sessions ORDER BY last_active_at DESC').all() as SessionRow[]
  return rows.map(toSession)
}

export function getSession(id: string): SessionRecord | null {
  const row = getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
  return row ? toSession(row) : null
}

export function createSession(input: {
  agentId: string
  workspaceId: string
  title: string
  mode: SessionRecord['mode']
  cwd: string
  argv: string[]
}): SessionRecord {
  const now = Date.now()
  const record: SessionRecord = {
    id: randomUUID(),
    agentId: input.agentId,
    workspaceId: input.workspaceId,
    title: input.title,
    mode: input.mode,
    status: 'idle',
    cwd: input.cwd,
    argv: input.argv,
    createdAt: now,
    startedAt: null,
    endedAt: null,
    settledAt: null,
    exitCode: null,
    lastActiveAt: now,
    pid: null,
    hwnd: null,
    windowTitle: null
  }
  getDb()
    .prepare(
      `INSERT INTO sessions
        (id, agent_id, workspace_id, title, mode, status, cwd, argv,
         created_at, started_at, ended_at, settled_at, exit_code, last_active_at,
         pid, hwnd, window_title)
       VALUES
        (@id, @agentId, @workspaceId, @title, @mode, @status, @cwd, @argv,
         @createdAt, @startedAt, @endedAt, @settledAt, @exitCode, @lastActiveAt,
         @pid, @hwnd, @windowTitle)`
    )
    .run({ ...record, argv: JSON.stringify(record.argv) })
  return record
}

export function updateSession(
  id: string,
  patch: Partial<
    Pick<
      SessionRecord,
      | 'status'
      | 'startedAt'
      | 'endedAt'
      | 'settledAt'
      | 'exitCode'
      | 'lastActiveAt'
      | 'title'
      | 'pid'
      | 'hwnd'
      | 'windowTitle'
    >
  >
): void {
  const columns: string[] = []
  const values: Record<string, unknown> = { id }
  const map: Record<string, string> = {
    status: 'status',
    startedAt: 'started_at',
    endedAt: 'ended_at',
    settledAt: 'settled_at',
    exitCode: 'exit_code',
    lastActiveAt: 'last_active_at',
    title: 'title',
    pid: 'pid',
    hwnd: 'hwnd',
    windowTitle: 'window_title'
  }
  for (const [key, column] of Object.entries(map)) {
    if (key in patch) {
      columns.push(`${column} = @${key}`)
      values[key] = patch[key as keyof typeof patch]
    }
  }
  if (columns.length === 0) return
  getDb()
    .prepare(`UPDATE sessions SET ${columns.join(', ')} WHERE id = @id`)
    .run(values)
}

export function removeSession(id: string): void {
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id)
}

/* -------------------------------- settings ------------------------------- */

export function getSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, value)
}

/**
 * 应用启动时把上次遗留的 running 状态收敛掉。
 * 进程随应用退出已消失，DB 里的 running 只是脏数据。
 */
export function reconcileRunningSessions(): number {
  const now = Date.now()
  const result = getDb()
    .prepare(
      `UPDATE sessions
         SET status = 'killed',
             ended_at = COALESCE(ended_at, ?),
             settled_at = COALESCE(settled_at, ?),
             last_active_at = ?
       WHERE status = 'running'`
    )
    .run(now, now, now)
  // 应用异常退出时，可能已经记了 ended_at 但没来得及写 settled_at
  getDb()
    .prepare(
      `UPDATE sessions
          SET settled_at = COALESCE(settled_at, ended_at)
        WHERE ended_at IS NOT NULL AND settled_at IS NULL`
    )
    .run()
  return result.changes
}
