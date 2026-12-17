import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getScrollbackDir } from './env'
import { getSetting } from './db/repositories'
import { ptyManager } from './pty/manager'
import { pruneOrphanChangeData } from './changes/retention'
import { importAllArchiveChanges } from './changes/archive'
import { isArchiveReadAllowed } from './privacy'
import { compactFtsIndex } from './db/fts-maintenance'
import { createLogger } from './logger'

const log = createLogger('maintenance')
const DAY = 24 * 60 * 60 * 1000

/**
 * 终端原始流 / 文本快照的保留窗口。
 * 归档事件已有自己的裁剪策略；这里只处理 scrollback 目录，避免无限增长。
 */
export function pruneScrollback(retentionDays?: number): number {
  const days =
    retentionDays ??
    (Number(getSetting('archive.scrollbackRetentionDays')) || 90)
  if (days <= 0) return 0

  const cutoff = Date.now() - days * DAY
  const dir = getScrollbackDir()
  let removed = 0

  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return 0
  }

  for (const file of files) {
    const match = /^(.*)\.(log|txt|meta\.json)$/.exec(file)
    if (!match) continue
    const sessionId = match[1]
    if (ptyManager.isRunning(sessionId)) continue

    const full = join(dir, file)
    try {
      const info = statSync(full)
      if (info.mtimeMs >= cutoff) continue
      unlinkSync(full)
      removed += 1
    } catch {
      /* 文件可能刚被删除 */
    }
  }

  if (removed > 0) log.info('清理过期终端快照', { removed, days })
  return removed
}

/** 孤儿基线回收：纯补漏，失败只记日志，绝不影响启动或主流程 */
function runRetention(): void {
  void pruneOrphanChangeData().catch((error) => {
    log.debug('孤儿基线回收失败', { error: String(error) })
  })
}

/** 补扫归档会话里的文件改动：新导入的归档会话才能进审阅队列（归档未开启时跳过） */
function runArchiveChangeScan(): void {
  if (!isArchiveReadAllowed()) return
  void importAllArchiveChanges()
    .then((count) => {
      if (count > 0) log.info('归档改动补扫完成', { count })
    })
    .catch((error) => {
      log.debug('归档改动补扫失败', { error: String(error) })
    })
}

/**
 * 归档索引碎片整理。
 *
 * FTS5 的段合并必须显式执行 —— PRAGMA optimize 只做 ANALYZE，不会合并 segment，
 * 所以每次全量重导入之后索引都会越来越松散（实测 44k 事件时索引占掉 1.2GB）。
 * 重建 + VACUUM 很慢，放到启动后的空闲时段跑，不阻塞启动。
 */
function scheduleFtsCompaction(): void {
  const timer = setTimeout(() => {
    try {
      const result = compactFtsIndex()
      if (result.ran) {
        log.info('归档索引整理完成', {
          beforeMb: Math.round(result.before.dbBytes / 1048576),
          afterMb: Math.round(result.after.dbBytes / 1048576),
          durationMs: result.durationMs
        })
      } else {
        log.debug('归档索引无需整理', { reason: result.reason })
      }
    } catch (error) {
      log.warn('归档索引整理失败', { error: String(error) })
    }
  }, 60_000)
  timer.unref?.()
}

/** 启动时清一次，之后每 6 小时复查；定时器不阻止应用退出 */
export function startMaintenance(): () => void {
  pruneScrollback()
  runRetention()
  runArchiveChangeScan()
  scheduleFtsCompaction()
  const timer = setInterval(() => {
    pruneScrollback()
    runRetention()
    runArchiveChangeScan()
    scheduleFtsCompaction()
  }, 6 * 60 * 60 * 1000)
  timer.unref()
  return () => clearInterval(timer)
}
