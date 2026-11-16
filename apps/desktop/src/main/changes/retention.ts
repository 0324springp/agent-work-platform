import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { createLogger } from '../logger'
import {
  deleteBaseline,
  deleteChangeSetForSession,
  listBaselines,
  listChangeSets
} from '../db/change-repo'
import { listSessions } from '../db/repositories'
import { notifyChangesChanged } from './service'

const exec = promisify(execFile)
const log = createLogger('changes-retention')
const REF_PREFIX = 'refs/awp/sessions/'

export interface RetentionReport {
  scannedRepos: number
  liveSessions: number
  orphanRefs: number
  orphanBaselines: number
  kept: number
}

async function git(cwd: string, args: string[]): Promise<string> {
  return exec('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
    timeout: 10_000
  }).then((result) => result.stdout)
}

function sessionIdFromRef(ref: string): string | null {
  if (!ref.startsWith(REF_PREFIX)) return null
  const id = ref.slice(REF_PREFIX.length)
  return id || null
}

/**
 * 回收「会话已不存在」的遗留数据，补齐 cleanupSessionChanges 因应用崩溃、
 * git 繁忙或旧版本升级而没清干净的部分。
 *
 * 安全边界：
 * - 现存会话（running / ended / 接管中）的基线、改动集合、隐藏 ref 一律保留；
 * - 只按 sessionId 精确删除，不会碰到 WorkBuddy 只读 ChangeSet；
 * - 单个仓库失败不影响其它仓库，任何异常都不向上抛出（维护任务不能影响启动）；
 * - dryRun 只统计不删除，便于人工核对。
 *
 * 按时间 / 数量回收活跃会话的历史审阅数据不在本函数范围内，留待后续显式配置。
 */
export async function pruneOrphanChangeData(
  options: { dryRun?: boolean } = {}
): Promise<RetentionReport> {
  const dryRun = options.dryRun ?? false
  const report: RetentionReport = {
    scannedRepos: 0,
    liveSessions: 0,
    orphanRefs: 0,
    orphanBaselines: 0,
    kept: 0
  }

  try {
    const live = new Set(listSessions().map((session) => session.id))
    report.liveSessions = live.size

    const rows = listBaselines()
    const orphanRows = rows.filter((row) => !live.has(row.sessionId))
    report.orphanBaselines = orphanRows.length

    // 已知仓库：基线 + 改动集合里记录过的 repoRoot
    const repoRoots = new Set<string>()
    for (const root of rows.map((row) => row.repoRoot)) {
      if (root && existsSync(root)) repoRoots.add(root)
    }
    for (const set of listChangeSets(1000)) {
      if (set.repoRoot && existsSync(set.repoRoot)) repoRoots.add(set.repoRoot)
    }

    const refsToDelete = new Map<string, string>()
    for (const repoRoot of repoRoots) {
      report.scannedRepos += 1
      let output: string
      try {
        output = await git(repoRoot, ['for-each-ref', '--format=%(refname)', REF_PREFIX])
      } catch (error) {
        log.debug('扫描会话基线 ref 失败', { repoRoot, error: String(error) })
        continue
      }
      for (const line of output.split('\n')) {
        const ref = line.trim()
        const sessionId = sessionIdFromRef(ref)
        if (!sessionId) continue
        if (live.has(sessionId)) {
          report.kept += 1
          continue
        }
        refsToDelete.set(ref, repoRoot)
      }
    }
    report.orphanRefs = refsToDelete.size

    if (dryRun) return report

    for (const [ref, repoRoot] of refsToDelete) {
      try {
        await git(repoRoot, ['update-ref', '-d', ref])
      } catch (error) {
        log.debug('删除遗留基线 ref 失败', { ref, error: String(error) })
      }
    }
    for (const row of orphanRows) {
      deleteChangeSetForSession(row.sessionId)
      deleteBaseline(row.sessionId)
    }

    if (refsToDelete.size > 0 || orphanRows.length > 0) {
      log.info('清理孤儿基线与隐藏 ref', {
        refs: refsToDelete.size,
        baselines: orphanRows.length,
        kept: report.kept
      })
      notifyChangesChanged()
    }
    return report
  } catch (error) {
    log.debug('孤儿基线回收跳过', { error: String(error) })
    return report
  }
}
