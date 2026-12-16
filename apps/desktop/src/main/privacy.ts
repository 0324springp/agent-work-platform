import { getDb } from './db'
import { getSetting, setSetting } from './db/repositories'
import { createLogger } from './logger'

const log = createLogger('privacy')

/**
 * P2-6：归档数据处理的用户选择。
 *
 * 产品口径（与 PRIVACY.md / 首次运行告知一致）：
 * - 应用启动时会读取本机第三方 Agent 的会话文件并解析进本地数据库（「归档」）；
 * - 这是唯一的「读取用户其它数据」的入口，因此需要显式的同意 / 拒绝；
 * - 默认关（opt-in）：用户在首次运行告知里同意之前，不读任何第三方文件。
 *
 * 为什么存 settings 表而不是 localStorage：
 * 关闭归档的职责在主进程（startArchiveService / importWorkBuddyChanges），
 * 主进程读不到渲染层的 localStorage；settings 表两边决策都够用。
 */

export const ARCHIVE_ENABLED_KEY = 'archive.enabled'

/** 用户是否同意开启归档读取；默认关 */
export function readArchiveEnabled(): boolean {
  return getSetting(ARCHIVE_ENABLED_KEY) === '1'
}

/** 记录用户的选择；只在值变化时写库 */
export function writeArchiveEnabled(enabled: boolean): boolean {
  const previous = readArchiveEnabled()
  if (previous !== enabled) {
    setSetting(ARCHIVE_ENABLED_KEY, enabled ? '1' : '0')
    log.info('归档开关变更', { enabled })
  }
  return enabled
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
    'archive.changeScanned'
  ]) {
    setSetting(key, '')
  }
}
