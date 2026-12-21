import { canReadArchive, resolveArchivePrivacy, type ArchivePrivacy } from '@awp/core'
import { getDb } from './db'
import { getSetting, setSetting } from './db/repositories'
import { createLogger } from './logger'

const log = createLogger('privacy')

export const ARCHIVE_ENABLED_KEY = 'archive.enabled'
const ARCHIVE_CONSENT_KEY = 'archive.consent'

/** 主进程不依赖 localStorage。没有授权时只展示默认偏好，所有读取入口都要等同意。 */
export function readArchivePrivacy(): ArchivePrivacy {
  return resolveArchivePrivacy(getSetting(ARCHIVE_ENABLED_KEY), getSetting(ARCHIVE_CONSENT_KEY))
}

export function isArchiveReadAllowed(): boolean {
  return canReadArchive(readArchivePrivacy())
}

/** 同意时即使与默认值相同，也必须把明确的选择与开关一起落盘。 */
export function writeArchiveEnabled(enabled: boolean): void {
  getDb().transaction(() => {
    setSetting(ARCHIVE_ENABLED_KEY, enabled ? '1' : '0')
    setSetting(ARCHIVE_CONSENT_KEY, enabled ? 'accepted' : 'declined')
  })()
  log.info('归档开关变更', { enabled })
}

/**
 * 关闭归档：清空已导入的归档会话、事件与只读 ChangeSet，
 * 解除 live 会话与归档会话的关联，清掉增量标记（下次开启时全量重扫）。
 *
 * 只动归档自己的数据：live 会话、工作区、终端记录、diff 审阅基线一概不碰。
 */
export function clearArchivedData(): void {
  const db = getDb()
  const run = db.transaction(() => {
    // 只读 ChangeSet：归档导入与 WorkBuddy 导入产生的（source IN ('archive','workbuddy')）
    db.prepare("DELETE FROM change_sets WHERE source = 'archive' OR source = 'workbuddy'").run()
    // live ↔ archive 关联全部解除
    db.prepare('UPDATE sessions SET archive_session_id = NULL WHERE archive_session_id IS NOT NULL').run()
    // FTS 索引行 + 归档事件 + 归档会话
    db.prepare(
      'DELETE FROM archive_events_fts WHERE rowid IN (SELECT id FROM archive_events)'
    ).run()
    db.prepare('DELETE FROM archive_events').run()
    db.prepare('DELETE FROM archived_sessions').run()
  })
  run()
  log.info('已清空归档数据')
}

/**
 * 关闭归档时需要同时清掉的增量标记 / 扫描标记。
 * 归档重开时全量重扫，保证不依赖旧状态。
 */
export function resetArchiveMarkers(): void {
  for (const key of [
    'archive.lastImportAt',
    'archive.parserVersion',
    'archive.opencode.source',
    'archive.sqlite.zcode.source',
    'archive.sqlite.antigravity-gui.source',
    'archive.changeScanned'
  ]) {
    setSetting(key, '')
  }
}
