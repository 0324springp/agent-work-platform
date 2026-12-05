import Database from 'better-sqlite3'
import { getDbPath } from '../env'
import { createLogger } from '../logger'
import { FTS_TEXT_LIMIT, type SqliteLike } from './migrations'
import { applyMigrations } from './migrate'

const log = createLogger('db')

let instance: Database.Database | null = null

export { FTS_TEXT_LIMIT }

export function openDb(): Database.Database {
  if (instance) return instance
  const file = getDbPath()
  log.info('打开数据库', { file })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const current = db.pragma('user_version', { simple: true }) as number
  const outcome = applyMigrations(db as unknown as SqliteLike, current)
  if (outcome.applied.length > 0) log.info('应用迁移', { versions: outcome.applied })
  if (outcome.skipped.length > 0) {
    log.info('迁移已生效，补记版本号', { versions: outcome.skipped })
  }
  if (outcome.degraded) log.error('归档索引重建失败，已退回空索引')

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
