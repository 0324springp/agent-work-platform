import type Database from 'better-sqlite3'
import { getDb } from './index'
import { createLogger } from '../logger'

const log = createLogger('fts')

/**
 * 库体积 / 索引正文体积 超过这个倍数，就认为索引碎片化了。
 *
 * trigram 索引正常状态下大约是索引正文的 8~9 倍；实测健康值约 9.6，
 * 碎片化后会飙到 60 以上（325k 个叶块 vs 重建后的 17k）。
 */
const BLOAT_RATIO_THRESHOLD = 20

/** 索引正文太小时不值得动 */
const MIN_INDEXED_BYTES = 4 * 1024 * 1024

export interface FtsHealth {
  dbBytes: number
  indexedTextBytes: number
  blocks: number
  ratio: number
  healthy: boolean
}

export interface FtsCompactionResult {
  ran: boolean
  reason: string
  before: FtsHealth
  after: FtsHealth
  durationMs: number
}

/** 读取当前索引健康状况 */
export function ftsIndexHealth(db: Database.Database = getDb()): FtsHealth {
  const pageCount = db.pragma('page_count', { simple: true }) as number
  const pageSize = db.pragma('page_size', { simple: true }) as number
  const dbBytes = pageCount * pageSize

  const textRow = db
    .prepare('SELECT COALESCE(SUM(LENGTH(c0)), 0) AS bytes FROM archive_events_fts_content')
    .get() as { bytes: number } | undefined
  const indexedTextBytes = textRow?.bytes ?? 0

  const blockRow = db.prepare('SELECT COUNT(*) AS n FROM archive_events_fts_data').get() as {
    n: number
  }
  const blocks = blockRow?.n ?? 0

  const ratio = indexedTextBytes > 0 ? dbBytes / indexedTextBytes : 0
  const healthy =
    indexedTextBytes < MIN_INDEXED_BYTES || ratio <= BLOAT_RATIO_THRESHOLD

  return { dbBytes, indexedTextBytes, blocks, ratio, healthy }
}

/**
 * 重建 FTS5 索引并回收空间。
 *
 * FTS5 的 'rebuild' 会把散落的 segment 合并成干净的一套；
 * 再 VACUUM 才会真正把磁盘空间还给文件系统（WAL 模式下还需要截断 WAL）。
 */
export function compactFtsIndex(options?: { force?: boolean }): FtsCompactionResult {
  const db = getDb()
  const before = ftsIndexHealth(db)

  if (!options?.force && before.healthy) {
    return {
      ran: false,
      reason: '索引体积正常，无需整理',
      before,
      after: before,
      durationMs: 0
    }
  }

  const started = Date.now()
  try {
    db.exec("INSERT INTO archive_events_fts(archive_events_fts) VALUES('rebuild')")
    db.exec('VACUUM')
    db.pragma('wal_checkpoint(TRUNCATE)')
  } catch (error) {
    log.warn('FTS 索引整理失败', { error: String(error) })
    return {
      ran: false,
      reason: '整理失败：' + String(error),
      before,
      after: ftsIndexHealth(db),
      durationMs: Date.now() - started
    }
  }

  const after = ftsIndexHealth(db)
  log.info('FTS 索引已整理', {
    beforeBytes: before.dbBytes,
    afterBytes: after.dbBytes,
    beforeBlocks: before.blocks,
    afterBlocks: after.blocks,
    durationMs: Date.now() - started
  })

  return {
    ran: true,
    reason: '索引碎片化，已重建',
    before,
    after,
    durationMs: Date.now() - started
  }
}
