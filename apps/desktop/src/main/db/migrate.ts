import {
  FTS_MIGRATION_INDEX,
  MIGRATIONS,
  MIGRATION_COLUMNS,
  MIGRATION_GUARDS,
  hasColumn,
  type SqliteLike
} from './migrations'

export interface MigrationOutcome {
  /** 真正执行的迁移版本（1 起） */
  applied: number[]
  /** 因守卫命中而跳过的版本 */
  skipped: number[]
  /** 归档索引重建失败，已降级 */
  degraded: boolean
}

/**
 * 回滚「迁移改了一半」的遗留状态。
 * SQLite 没有 ADD COLUMN IF NOT EXISTS，只能先把该迁移新增的列删掉再重跑。
 */
function rollbackPartialMigration(db: SqliteLike, index: number): void {
  for (const spec of MIGRATION_COLUMNS[index] ?? []) {
    const [table, column] = spec.split('.')
    if (!table || !column || !hasColumn(db, table, column)) continue
    try {
      db.exec('ALTER TABLE ' + table + ' DROP COLUMN ' + column)
    } catch {
      /* 列删不掉就让它在下面触发明确的报错 */
    }
  }
}

/**
 * 应用迁移。
 *
 * - 每个迁移包在事务里：崩溃不会留下半应用状态
 * - 守卫命中说明该迁移早已生效（上次崩在版本号写入之前），直接补版本号
 * - v8 重建 FTS 失败时降级成空索引，不阻断应用启动
 */
export function applyMigrations(db: SqliteLike, current: number): MigrationOutcome {
  const applied: number[] = []
  const skipped: number[] = []
  let degraded = false

  for (let v = current; v < MIGRATIONS.length; v += 1) {
    const sql = MIGRATIONS[v]
    if (!sql) continue

    const guard = MIGRATION_GUARDS[v]
    if (guard?.(db)) {
      db.exec('PRAGMA user_version = ' + String(v + 1))
      skipped.push(v + 1)
      continue
    }

    rollbackPartialMigration(db, v)

    const rebuildsSessions = v === 10
    let restoreForeignKeys = false
    if (rebuildsSessions) {
      try {
        const fkRow = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined
        if (fkRow?.foreign_keys === 1) {
          db.exec('PRAGMA foreign_keys = OFF')
          restoreForeignKeys = true
        }
      } catch {
        /* 忽略不支持的 PRAGMA 查询 */
      }
    }

    try {
      db.exec('BEGIN')
      db.exec(sql)
      db.exec('PRAGMA user_version = ' + String(v + 1))
      db.exec('COMMIT')
      applied.push(v + 1)
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* 事务可能已经自动回滚 */
      }
      if (v === FTS_MIGRATION_INDEX) {
        // 归档索引重建失败不该让整个应用起不来：退回一个空索引
        try {
          db.exec(
            'DROP TABLE IF EXISTS archive_events_fts;' +
              "CREATE VIRTUAL TABLE archive_events_fts USING fts5(text, tokenize = 'trigram');"
          )
          db.exec('PRAGMA user_version = ' + String(v + 1))
          degraded = true
        } catch {
          /* 退回也失败就让调用方处理 */
        }
        continue
      }
      throw error
    } finally {
      if (restoreForeignKeys) {
        try {
          db.exec('PRAGMA foreign_keys = ON')
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  return { applied, skipped, degraded }
}
