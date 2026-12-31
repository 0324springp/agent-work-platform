export const MIGRATIONS: string[] = [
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
  `,

  /* v9 —— P0 等待信号 + P0.5 live ↔ archive 打通：
     sessions 表补 waiting 状态字段与 archive_session_id 外键，
     让「正在跑的会话」和「归档里的同一段对话」指向同一条记录。 */
  `
  ALTER TABLE sessions ADD COLUMN waiting_since INTEGER;
  ALTER TABLE sessions ADD COLUMN waiting_reason TEXT;
  ALTER TABLE sessions ADD COLUMN archive_session_id TEXT;

  CREATE INDEX IF NOT EXISTS idx_sessions_archive_session
    ON sessions(archive_session_id);

  -- live 会话自己的结构化事件（授权确认等）。
  -- 归档会话的事件存在 archive_events 里；live 会话在跑的时候还没落盘，
  -- 需要一个独立的小表承载「运行中就产生了」的事件。
  CREATE TABLE IF NOT EXISTS live_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    seq         INTEGER NOT NULL,
    ts          INTEGER NOT NULL,
    type        TEXT NOT NULL,
    role        TEXT,
    text        TEXT NOT NULL,
    tool_name   TEXT,
    payload_raw TEXT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_live_events_session_seq
    ON live_events(session_id, seq);
  `,

  /* v10 —— 非 Git 工作区的内容快照：
     只有文件清单时只知道「哪个文件变了」，看不到改了什么也无法回滚；
     存下文本内容后，非 Git 工作区同样能逐 hunk 审阅与回滚。 */
  `
  CREATE TABLE IF NOT EXISTS change_snapshot_files (
    session_id TEXT NOT NULL,
    path      TEXT NOT NULL,
    size      INTEGER NOT NULL,
    mtime     INTEGER NOT NULL,
    content   TEXT,
    PRIMARY KEY (session_id, path)
  );
  `,

  /* v11 —— GUI 工具与工作区解耦：
     sessions.workspace_id 改为可空，历史上的 mode = 'window' 会话自动置为 NULL，
     保留其标题、状态与时间等记录；CLI（pty）会话仍保留原 workspace_id 外键。 */
  `
  CREATE TABLE sessions_new (
    id                 TEXT PRIMARY KEY,
    agent_id           TEXT NOT NULL,
    workspace_id       TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
    title              TEXT NOT NULL,
    mode               TEXT NOT NULL,
    status             TEXT NOT NULL,
    cwd                TEXT NOT NULL,
    argv               TEXT NOT NULL,
    created_at         INTEGER NOT NULL,
    started_at         INTEGER,
    ended_at           INTEGER,
    exit_code          INTEGER,
    last_active_at     INTEGER NOT NULL,
    settled_at         INTEGER,
    pid                INTEGER,
    hwnd               INTEGER,
    window_title       TEXT,
    waiting_since      INTEGER,
    waiting_reason     TEXT,
    archive_session_id TEXT
  );

  INSERT INTO sessions_new (
    id, agent_id, workspace_id, title, mode, status, cwd, argv,
    created_at, started_at, ended_at, exit_code, last_active_at,
    settled_at, pid, hwnd, window_title, waiting_since, waiting_reason, archive_session_id
  )
  SELECT
    id, agent_id,
    CASE WHEN mode = 'window' THEN NULL ELSE workspace_id END,
    title, mode, status, cwd, argv,
    created_at, started_at, ended_at, exit_code, last_active_at,
    settled_at, pid, hwnd, window_title, waiting_since, waiting_reason, archive_session_id
  FROM sessions;

  DROP TABLE sessions;
  ALTER TABLE sessions_new RENAME TO sessions;

  CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_archive_session ON sessions(archive_session_id);
  `,

  /* v12 —— 本产品原生 Agent（pi-coding-agent 内核）轻量会话索引表。
   * 对话正文、分支树与 Compaction 全由 pi 原生 SessionManager JSONL 负责。 */
  `
  CREATE TABLE IF NOT EXISTS native_agent_threads (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    workspace_id        TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
    cwd                 TEXT NOT NULL,
    session_file        TEXT NOT NULL UNIQUE,
    provider_mode       TEXT NOT NULL DEFAULT 'byok',
    provider_id         TEXT NOT NULL,
    model_id            TEXT NOT NULL,
    total_input_tokens  INTEGER NOT NULL DEFAULT 0,
    total_output_tokens INTEGER NOT NULL DEFAULT 0,
    total_credits_cost  INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_native_agent_threads_updated
    ON native_agent_threads(updated_at DESC);
  `
]

/* ------------------------------------------------------------------ */
/* 迁移守卫：判断某个迁移是否已经完整生效                              */
/* ------------------------------------------------------------------ */

/** 进入 trigram 索引的正文上限（字符）；与 v8 迁移里的 substr 长度保持一致 */
export const FTS_TEXT_LIMIT = 1024

/** v8 是重建 FTS 索引的那一步；它失败时只降级为空索引，不阻断启动 */
export const FTS_MIGRATION_INDEX = 7

/**
 * 迁移逻辑只依赖最小的 SQLite 能力集合，
 * 这样同一份逻辑既能在 better-sqlite3 上跑，也能在测试里用 node:sqlite 跑。
 */
export interface SqliteLike {
  exec(sql: string): unknown
  prepare(sql: string): {
    get(...params: unknown[]): any
    all(...params: unknown[]): any[]
  }
}

export function tableExists(db: SqliteLike, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | undefined
  return Boolean(row)
}

export function hasColumn(db: SqliteLike, table: string, column: string): boolean {
  if (!tableExists(db, table)) return false
  const rows = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>
  return rows.some((row) => row.name === column)
}

export function isColumnNullable(db: SqliteLike, table: string, column: string): boolean {
  if (!tableExists(db, table)) return false
  const rows = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{
    name: string
    notnull: number
  }>
  const target = rows.find((row) => row.name === column)
  return Boolean(target && target.notnull === 0)
}

/**
 * v8 是否已经生效。
 *
 * 判据：不存在「正文超过 FTS_TEXT_LIMIT、却仍被完整索引」的事件。
 * v2 建的是不截断的索引，v8 之后超长正文只会留下前 1024 个字符。
 */
function ftsIndexIsTruncated(db: SqliteLike): boolean {
  if (!tableExists(db, 'archive_events_fts_content')) return false
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n ' +
        'FROM archive_events e ' +
        'JOIN archive_events_fts_content c ON c.id = e.id ' +
        'WHERE LENGTH(e.text) > ' + String(FTS_TEXT_LIMIT) +
        ' AND LENGTH(c.c0) > ' + String(FTS_TEXT_LIMIT)
    )
    .get() as { n: number }
  return row.n === 0
}

/**
 * 每个迁移的守卫：返回 true 表示该迁移已经完整生效，可以跳过。
 * null 表示该迁移全部由幂等语句构成（CREATE TABLE IF NOT EXISTS / UPDATE），不需要守卫。
 */
export const MIGRATION_GUARDS: Array<((db: SqliteLike) => boolean) | null> = [
  (db) =>
    tableExists(db, 'workspaces') &&
    tableExists(db, 'sessions') &&
    tableExists(db, 'settings'),
  (db) =>
    hasColumn(db, 'sessions', 'settled_at') &&
    tableExists(db, 'archived_sessions') &&
    tableExists(db, 'archive_events') &&
    tableExists(db, 'archive_events_fts'),
  (db) => hasColumn(db, 'workspaces', 'origin'),
  null, // v4 纯 UPDATE 回填
  (db) =>
    hasColumn(db, 'sessions', 'pid') &&
    hasColumn(db, 'sessions', 'hwnd') &&
    hasColumn(db, 'sessions', 'window_title'),
  (db) =>
    tableExists(db, 'change_baselines') &&
    tableExists(db, 'change_sets') &&
    tableExists(db, 'change_files'),
  (db) => hasColumn(db, 'change_sets', 'title'),
  (db) => ftsIndexIsTruncated(db),
  (db) =>
    hasColumn(db, 'sessions', 'waiting_since') &&
    hasColumn(db, 'sessions', 'waiting_reason') &&
    hasColumn(db, 'sessions', 'archive_session_id') &&
    tableExists(db, 'live_events'),
  (db) => tableExists(db, 'change_snapshot_files'),
  (db) => isColumnNullable(db, 'sessions', 'workspace_id'),
  (db) => tableExists(db, 'native_agent_threads')
]

/**
 * 每个迁移会新增的列。用于「迁移改了一半但版本号没跟上」的遗留库：
 * 先把这些列回退掉，再完整重跑该迁移，避免 duplicate column 报错。
 */
export const MIGRATION_COLUMNS: string[][] = [
  [],
  ['sessions.settled_at'],
  ['workspaces.origin'],
  [],
  ['sessions.pid', 'sessions.hwnd', 'sessions.window_title'],
  [],
  ['change_sets.title'],
  [],
  ['sessions.waiting_since', 'sessions.waiting_reason', 'sessions.archive_session_id'],
  [],
  [],
  []
]
