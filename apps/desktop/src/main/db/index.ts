import Database from 'better-sqlite3'
import { getDbPath } from '../env'
import { createLogger } from '../logger'

const log = createLogger('db')

let instance: Database.Database | null = null

const MIGRATIONS: string[] = [
  /* v1 */ `
  CREATE TABLE IF NOT EXISTS workspaces (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    path          TEXT NOT NULL UNIQUE,
    is_git        INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    last_opened_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id             TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    mode           TEXT NOT NULL,
    status         TEXT NOT NULL,
    cwd            TEXT NOT NULL,
    argv           TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    started_at     INTEGER,
    ended_at       INTEGER,
    exit_code      INTEGER,
    last_active_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  /* v2 —— M1 收尾（进程退出 / 收尾完成分离）+ M2 历史归档 */
  `
  ALTER TABLE sessions ADD COLUMN settled_at INTEGER;

  UPDATE sessions
     SET settled_at = ended_at
   WHERE ended_at IS NOT NULL AND settled_at IS NULL;

  CREATE TABLE IF NOT EXISTS archived_sessions (
    id             TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    workspace_id   TEXT,
    title          TEXT NOT NULL,
    cwd            TEXT,
    source_path    TEXT NOT NULL UNIQUE,
    source_kind    TEXT NOT NULL,
    model          TEXT,
    started_at     INTEGER NOT NULL,
    ended_at       INTEGER,
    message_count  INTEGER NOT NULL DEFAULT 0,
    event_count    INTEGER NOT NULL DEFAULT 0,
    input_tokens   INTEGER NOT NULL DEFAULT 0,
    output_tokens  INTEGER NOT NULL DEFAULT 0,
    cost           REAL,
    bytes          INTEGER NOT NULL DEFAULT 0,
    mtime          INTEGER NOT NULL DEFAULT 0,
    imported_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_archived_sessions_agent ON archived_sessions(agent_id);
  CREATE INDEX IF NOT EXISTS idx_archived_sessions_started ON archived_sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_archived_sessions_workspace ON archived_sessions(workspace_id);

  CREATE TABLE IF NOT EXISTS archive_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT NOT NULL REFERENCES archived_sessions(id) ON DELETE CASCADE,
    seq         INTEGER NOT NULL,
    ts          INTEGER NOT NULL,
    type        TEXT NOT NULL,
    role        TEXT,
    text        TEXT NOT NULL,
    tool_name   TEXT,
    payload_raw TEXT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_archive_events_session_seq
    ON archive_events(session_id, seq);
  CREATE INDEX IF NOT EXISTS idx_archive_events_ts ON archive_events(ts);

  CREATE VIRTUAL TABLE IF NOT EXISTS archive_events_fts
    USING fts5(text, tokenize = 'trigram');
  `,

  /* v3 —— 区分「用户主动添加」与「归档自动发现」的工作区，后者在左栏隐藏 */
  `
  ALTER TABLE workspaces ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';

  UPDATE workspaces
     SET origin = 'import'
   WHERE id NOT IN (SELECT DISTINCT workspace_id FROM sessions WHERE workspace_id IS NOT NULL)
     AND EXISTS (
       SELECT 1 FROM archived_sessions a
        WHERE a.workspace_id = workspaces.id
          AND ABS(a.imported_at - workspaces.created_at) < 10000
     );
  `,

  /* v4 —— 修正 v3 漏标的遗留数据：
     归档导入创建的工作区从未被 touchWorkspace 更新过，last_opened_at = created_at；
     用户主动添加 / 打开过的工作区通常会被 touch 或创建过会话。 */
  `
  UPDATE workspaces
     SET origin = 'import'
   WHERE origin = 'user'
     AND last_opened_at = created_at
     AND id NOT IN (SELECT DISTINCT workspace_id FROM sessions WHERE workspace_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM archived_sessions a WHERE a.workspace_id = workspaces.id);
  `,

  /* v5 —— M3 GUI 会话：进程与窗口句柄 */
  `
  ALTER TABLE sessions ADD COLUMN pid INTEGER;
  ALTER TABLE sessions ADD COLUMN hwnd INTEGER;
  ALTER TABLE sessions ADD COLUMN window_title TEXT;
  `,

  /* v6 —— M4 统一 Diff 审阅：基线 + ChangeSet + 文件 / hunk 审阅状态 */
  `
  CREATE TABLE IF NOT EXISTS change_baselines (
    session_id         TEXT PRIMARY KEY,
    repo_root          TEXT NOT NULL,
    base_ref           TEXT NOT NULL,
    base_commit        TEXT,
    baseline_untracked TEXT NOT NULL DEFAULT '[]',
    created_at         INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS change_sets (
    id                 TEXT PRIMARY KEY,
    session_id         TEXT,
    archive_session_id TEXT,
    agent_id           TEXT NOT NULL,
    workspace_id       TEXT,
    repo_root          TEXT NOT NULL,
    cwd                TEXT NOT NULL,
    source             TEXT NOT NULL,
    base_ref           TEXT,
    created_at         INTEGER NOT NULL,
    last_active_at     INTEGER NOT NULL,
    files_count        INTEGER NOT NULL DEFAULT 0,
    additions          INTEGER NOT NULL DEFAULT 0,
    deletions          INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_change_sets_session ON change_sets(session_id);
  CREATE INDEX IF NOT EXISTS idx_change_sets_active ON change_sets(last_active_at);

  CREATE TABLE IF NOT EXISTS change_files (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    change_set_id TEXT NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
    path          TEXT NOT NULL,
    old_path      TEXT,
    status        TEXT NOT NULL,
    additions     INTEGER NOT NULL DEFAULT 0,
    deletions     INTEGER NOT NULL DEFAULT 0,
    patch         TEXT,
    hunks_json    TEXT NOT NULL DEFAULT '[]',
    reviewed      TEXT NOT NULL DEFAULT 'pending',
    updated_at    INTEGER NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_change_files_set_path
    ON change_files(change_set_id, path);
  `,

  /* v7 —— ChangeSet 自带标题（归档 / WorkBuddy 历史会话没有 live session 可 join） */
  `
  ALTER TABLE change_sets ADD COLUMN title TEXT;
  `,

  /* v8 —— 压缩归档全文索引：trigram 索引体积约为原文的 8~9 倍，44k 事件曾占到 ~500MB。
     只索引每条事件的前 1024 字符（正文 / 思考 / 工具调用基本完整，长工具输出只保留开头），
     重建后配合 VACUUM 回收空间。archive-repo.ts 的写入路径使用同一个上限。 */
  `
  DROP TABLE IF EXISTS archive_events_fts;

  CREATE VIRTUAL TABLE archive_events_fts
    USING fts5(text, tokenize = 'trigram');

  INSERT INTO archive_events_fts (rowid, text)
    SELECT id, substr(text, 1, 1024)
      FROM archive_events
     WHERE length(trim(text)) > 0;

  INSERT INTO archive_events_fts (archive_events_fts) VALUES ('optimize');
  `
]

/** 进入 trigram 索引的正文上限（字符）；与 v8 迁移里的 substr 长度保持一致 */
export const FTS_TEXT_LIMIT = 1024

export function openDb(): Database.Database {
  if (instance) return instance
  const file = getDbPath()
  log.info('打开数据库', { file })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const current = db.pragma('user_version', { simple: true }) as number
  for (let v = current; v < MIGRATIONS.length; v += 1) {
    const sql = MIGRATIONS[v]
    if (!sql) continue
    db.exec(sql)
    db.pragma(`user_version = ${v + 1}`)
    log.info('应用迁移', { version: v + 1 })
  }

  // v8 重建了全文索引，删除的旧索引页需要 VACUUM 才能真正归还磁盘
  if (current < 8 && (db.pragma('user_version', { simple: true }) as number) >= 8) {
    const startedAt = Date.now()
    try {
      db.exec('VACUUM')
      log.info('数据库整理完成', { ms: Date.now() - startedAt })
    } catch (error) {
      log.warn('数据库 VACUUM 失败', { error: String(error) })
    }
    // WAL 模式下 VACUUM 会把整库页面写进 WAL（文件仍占原体积），需要截断回 0
    try {
      db.pragma('wal_checkpoint(TRUNCATE)')
    } catch (error) {
      log.warn('WAL 截断失败', { error: String(error) })
    }
  }

  try {
    db.pragma('optimize')
  } catch (error) {
    log.debug('PRAGMA optimize 失败', { error: String(error) })
  }

  instance = db
  return db
}

export function getDb(): Database.Database {
  if (!instance) return openDb()
  return instance
}

export function closeDb(): void {
  try {
    instance?.pragma('wal_checkpoint(TRUNCATE)')
  } catch (error) {
    log.debug('WAL checkpoint 失败', { error: String(error) })
  }
  instance?.close()
  instance = null
}
