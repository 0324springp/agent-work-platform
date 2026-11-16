import { watch, type FSWatcher } from 'node:fs'
import { join, relative } from 'node:path'
import type { SessionRecord } from '@awp/core'
import { createLogger } from './logger'
import { recordSessionActivity } from './activity'

const log = createLogger('file-activity')

const IGNORED = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'target', '.next'])
const DEDUPE_MS = 2500

const watchers = new Map<string, FSWatcher>()
/** 同一文件短时间内只记一次（编辑器保存会触发多次事件） */
const recent = new Map<string, number>()

function shouldIgnore(relativePath: string): boolean {
  if (!relativePath) return true
  const segments = relativePath.split(/[\\/]/)
  if (segments.some((segment) => IGNORED.has(segment))) return true
  // 编辑器临时文件 / 锁文件
  return /(^|[\\/])(\.#|~\$|.*\.swp$|.*\.tmp$)/.test(relativePath)
}

/** 会话运行期间监听工作区文件变化，产出「文件活动」时间线 */
export function startFileActivity(session: SessionRecord): void {
  if (watchers.has(session.id)) return
  try {
    const watcher = watch(session.cwd, { recursive: true }, (eventType, filename) => {
      if (!filename) return
      const rel = relative(session.cwd, join(session.cwd, filename))
      const key = `${session.id}:${rel.toLowerCase()}`
      const now = Date.now()
      const last = recent.get(key) ?? 0
      if (now - last < DEDUPE_MS) return
      recent.set(key, now)
      if (shouldIgnore(rel)) return
      recordSessionActivity(
        session,
        'file',
        eventType === 'rename' ? '新增 / 删除文件' : '文件已修改',
        rel.replace(/\\/g, '/')
      )
    })
    watcher.on('error', (error) => {
      log.debug('文件活动监听错误', { sessionId: session.id, error: String(error) })
      stopFileActivity(session.id)
    })
    watchers.set(session.id, watcher)
  } catch (error) {
    log.debug('无法监听工作区文件', {
      sessionId: session.id,
      cwd: session.cwd,
      error: String(error)
    })
  }
}

export function stopFileActivity(sessionId: string): void {
  const watcher = watchers.get(sessionId)
  if (!watcher) return
  watcher.close()
  watchers.delete(sessionId)
  for (const key of recent.keys()) {
    if (key.startsWith(`${sessionId}:`)) recent.delete(key)
  }
}

export function stopAllFileActivity(): void {
  for (const watcher of watchers.values()) watcher.close()
  watchers.clear()
  recent.clear()
}
