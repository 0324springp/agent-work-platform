import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../apps/desktop/src/main/db/migrate'
import {
  MIGRATIONS,
  hasColumn,
  tableExists,
  type SqliteLike
} from '../apps/desktop/src/main/db/migrations'

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

function asSqlite(db: DatabaseSync): SqliteLike {
  return db as unknown as SqliteLike
}

test('全量迁移后版本号与表结构正确', () => {
  const db = new DatabaseSync(':memory:')
  const outcome = applyMigrations(asSqlite(db), 0)
  assert.ok(outcome.applied.length > 0)
  assert.equal(outcome.degraded, false)
  assert.equal(userVersion(db), MIGRATIONS.length)

  assert.ok(tableExists(asSqlite(db), 'workspaces'))
  assert.ok(tableExists(asSqlite(db), 'sessions'))
  assert.ok(tableExists(asSqlite(db), 'settings'))
  assert.ok(tableExists(asSqlite(db), 'archived_sessions'))
  assert.ok(tableExists(asSqlite(db), 'archive_events'))
  assert.ok(tableExists(asSqlite(db), 'change_baselines'))
  assert.ok(tableExists(asSqlite(db), 'change_sets'))
  assert.ok(tableExists(asSqlite(db), 'change_files'))

  assert.ok(hasColumn(asSqlite(db), 'sessions', 'settled_at'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'pid'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'hwnd'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'window_title'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'waiting_since'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'waiting_reason'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'archive_session_id'))
  assert.ok(hasColumn(asSqlite(db), 'workspaces', 'origin'))
  assert.ok(hasColumn(asSqlite(db), 'change_sets', 'title'))
  assert.ok(tableExists(asSqlite(db), 'live_events'))
})

test('v9 之后 live_events 可写且 seq 在会话内唯一', () => {
  const db = new DatabaseSync(':memory:')
  applyMigrations(asSqlite(db), 0)
  db.exec(
    "INSERT INTO workspaces (id, name, path, is_git, created_at, last_opened_at, origin) " +
      "VALUES ('w', 'demo', 'C:/demo', 0, 0, 0, 'user')"
  )
  db.exec(
    "INSERT INTO sessions (id, agent_id, workspace_id, title, mode, status, cwd, argv, created_at, last_active_at) " +
      "VALUES ('s', 'pi', 'w', 'demo', 'pty', 'running', 'C:/demo', '[]', 0, 0)"
  )
  db.exec(
    "INSERT INTO live_events (session_id, seq, ts, type, text) VALUES ('s', 1, 100, 'approval', 'needs confirmation')"
  )
  const row = db
    .prepare('SELECT type, text FROM live_events WHERE session_id = ? AND seq = 1')
    .get('s') as { type: string; text: string }
  assert.equal(row.type, 'approval')
  assert.equal(row.text, 'needs confirmation')

  // 同一会话内 seq 不能重复
  assert.throws(() =>
    db.exec(
      "INSERT INTO live_events (session_id, seq, ts, type, text) VALUES ('s', 1, 200, 'approval', 'dup')"
    )
  )
})

test('v9 半应用迁移（列加了但表没建）能被修复', () => {
  const db = new DatabaseSync(':memory:')
  // 停在 v8
  for (let v = 0; v < 8; v += 1) db.exec(MIGRATIONS[v])
  db.exec('PRAGMA user_version = 8')
  // 模拟 v9 崩在中间：列加了，表还没建
  db.exec('ALTER TABLE sessions ADD COLUMN waiting_since INTEGER')
  db.exec('ALTER TABLE sessions ADD COLUMN waiting_reason TEXT')
  db.exec('ALTER TABLE sessions ADD COLUMN archive_session_id TEXT')

  const outcome = applyMigrations(asSqlite(db), 8)
  assert.ok(outcome.applied.includes(9))
  assert.ok(tableExists(asSqlite(db), 'live_events'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'waiting_since'))
  assert.equal(userVersion(db), MIGRATIONS.length)
})

test('重复执行迁移是幂等的', () => {
  const db = new DatabaseSync(':memory:')
  applyMigrations(asSqlite(db), 0)
  const second = applyMigrations(asSqlite(db), userVersion(db))
  assert.equal(second.applied.length, 0)
  assert.equal(userVersion(db), MIGRATIONS.length)
})

test('半应用迁移（列已加但版本号没跟上）能被修复', () => {
  const db = new DatabaseSync(':memory:')
  // 先只跑到 v4
  for (let v = 0; v < 4; v += 1) db.exec(MIGRATIONS[v])
  db.exec('PRAGMA user_version = 4')
  // 模拟 v5 崩在中间：只加了 pid，hwnd / window_title 还没加
  db.exec('ALTER TABLE sessions ADD COLUMN pid INTEGER')

  const outcome = applyMigrations(asSqlite(db), 4)
  assert.ok(outcome.applied.includes(5))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'pid'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'hwnd'))
  assert.ok(hasColumn(asSqlite(db), 'sessions', 'window_title'))
  assert.equal(userVersion(db), MIGRATIONS.length)
})

test('已完整生效的迁移会被守卫跳过', () => {
  const db = new DatabaseSync(':memory:')
  applyMigrations(asSqlite(db), 0)
  // 版本号被人为改小，守卫应当识别出「早已生效」并补记版本号
  db.exec('PRAGMA user_version = 4')
  const outcome = applyMigrations(asSqlite(db), 4)
  assert.equal(outcome.applied.length, 0)
  assert.ok(outcome.skipped.length > 0)
  assert.equal(userVersion(db), MIGRATIONS.length)
})

test('v8 之后 FTS 索引存在且可写', () => {
  const db = new DatabaseSync(':memory:')
  applyMigrations(asSqlite(db), 0)
  assert.ok(tableExists(asSqlite(db), 'archive_events_fts'))
  db.exec(
    "INSERT INTO archived_sessions (id, agent_id, title, source_path, source_kind, started_at, message_count, event_count, input_tokens, output_tokens, bytes, mtime, imported_at) " +
      "VALUES ('s', 'pi', 'demo', 'C:/demo.jsonl', 'jsonl', 0, 1, 1, 0, 0, 0, 0, 0)"
  )
  db.exec(
    "INSERT INTO archive_events (session_id, seq, ts, type, text) VALUES ('s', 1, 0, 'message', 'hello world')"
  )
  db.exec("INSERT INTO archive_events_fts (rowid, text) VALUES (1, 'hello world')")
  const hits = db
    .prepare('SELECT count(*) AS c FROM archive_events_fts WHERE archive_events_fts MATCH ?')
    .get('"hello"') as { c: number }
  assert.equal(hits.c, 1)
})

test('v8 会把超长正文截断进索引', () => {
  const db = new DatabaseSync(':memory:')
  // 先停在 v7
  for (let v = 0; v < 7; v += 1) db.exec(MIGRATIONS[v])
  db.exec('PRAGMA user_version = 7')

  db.exec(
    "INSERT INTO archived_sessions (id, agent_id, title, source_path, source_kind, started_at, message_count, event_count, input_tokens, output_tokens, bytes, mtime, imported_at) " +
      "VALUES ('s', 'pi', 'demo', 'C:/demo.jsonl', 'jsonl', 0, 1, 1, 0, 0, 0, 0, 0)"
  )
  db.exec(
    "INSERT INTO archive_events (session_id, seq, ts, type, text) VALUES ('s', 1, 0, 'message', '" +
      'x'.repeat(5000) +
      "')"
  )
  // 按 v2 的方式建索引：完整正文，不截断
  db.exec('DROP TABLE IF EXISTS archive_events_fts')
  db.exec("CREATE VIRTUAL TABLE archive_events_fts USING fts5(text, tokenize = 'trigram')")
  db.exec('INSERT INTO archive_events_fts (rowid, text) SELECT id, text FROM archive_events')

  const outcome = applyMigrations(asSqlite(db), 7)
  assert.ok(outcome.applied.includes(8), 'v8 应该被重新执行')
  const len = (
    db.prepare('SELECT LENGTH(c0) AS len FROM archive_events_fts_content').get() as { len: number }
  ).len
  assert.equal(len, 1024)
})
