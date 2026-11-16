import { execFile } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow } from 'electron'
import { IPC, type ChangeFile, type ChangeHunk, type ChangeSetDetail } from '@awp/core'
import type { SessionRecord } from '@awp/core'
import { createLogger } from '../logger'
import {
  deleteBaseline,
  deleteChangeSetForSession,
  getBaseline,
  getChangeFile,
  getChangeSet,
  getChangeSetForFile,
  listChangeSets,
  saveBaseline,
  updateFileReview,
  upsertChangeSet
} from '../db/change-repo'
import {
  captureGitBaseline,
  computeGitChanges,
  computeSnapshotChanges,
  detectGitRoot,
  snapshotWorkspace,
  type Baseline,
  type SnapshotEntry
} from './git'

const exec = promisify(execFile)
const log = createLogger('changes')

const MAX_PATCH_BYTES = 4 * 1024 * 1024

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.evtChangesChanged)
  }
}

/** 外部导入（WorkBuddy 等）完成后通知渲染层刷新 */
export function notifyChangesChanged(): void {
  broadcast()
}

function setOf(session: SessionRecord): { id: string } {
  return { id: `cs:${session.id}` }
}

/** 会话启动前捕获基线；重复调用幂等 */
export async function ensureBaseline(session: SessionRecord): Promise<void> {
  const existing = getBaseline(session.id)
  if (existing) return
  const gitBaseline = await captureGitBaseline(session.id, session.cwd)
  if (gitBaseline) {
    saveBaseline({
      sessionId: session.id,
      repoRoot: gitBaseline.repoRoot,
      baseRef: gitBaseline.baseRef,
      baseCommit: gitBaseline.baseCommit,
      untracked: gitBaseline.untracked,
      createdAt: gitBaseline.createdAt
    })
    return
  }
  // 非 Git：记录文件 mtime / size 快照，仅用于发现变更文件
  const snapshot = await snapshotWorkspace(session.cwd)
  saveBaseline({
    sessionId: session.id,
    repoRoot: '',
    baseRef: 'snapshot',
    baseCommit: null,
    untracked: snapshot,
    createdAt: Date.now()
  })
  log.info('捕获文件快照基线', { sessionId: session.id, files: snapshot.length })
}

interface BaselineData {
  sessionId: string
  repoRoot: string
  baseRef: string
  baseCommit: string | null
  untracked: unknown
  createdAt: number
}

function toGitBaseline(row: BaselineData): Baseline {
  return {
    repoRoot: row.repoRoot,
    baseRef: row.baseRef,
    baseCommit: row.baseCommit,
    untracked: Array.isArray(row.untracked) ? (row.untracked as string[]) : [],
    createdAt: row.createdAt
  }
}

/** 重新计算某个会话的改动集合 */
export async function refreshChangesForSession(
  session: SessionRecord
): Promise<ChangeSetDetail | null> {
  const baselineRow = getBaseline(session.id)
  if (!baselineRow) return null
  try {
    if (baselineRow.repoRoot) {
      const baseline = toGitBaseline(baselineRow)
      const changes = await computeGitChanges(baseline)
      upsertChangeSet({
        id: setOf(session).id,
        sessionId: session.id,
        agentId: session.agentId,
        workspaceId: session.workspaceId,
        repoRoot: baseline.repoRoot,
        cwd: session.cwd,
        source: 'git',
        baseRef: baseline.baseRef,
        title: session.title,
        changes
      })
    } else {
      const snapshot = Array.isArray(baselineRow.untracked)
        ? (baselineRow.untracked as SnapshotEntry[])
        : []
      const changes = await computeSnapshotChanges(session.cwd, snapshot)
      upsertChangeSet({
        id: setOf(session).id,
        sessionId: session.id,
        agentId: session.agentId,
        workspaceId: session.workspaceId,
        repoRoot: '',
        cwd: session.cwd,
        source: 'snapshot',
        baseRef: null,
        title: session.title,
        changes
      })
    }
    const detail = getChangeSet(setOf(session).id)
    if (detail) {
      log.info('刷新改动集合', {
        sessionId: session.id,
        files: detail.set.filesCount,
        additions: detail.set.additions,
        deletions: detail.set.deletions
      })
      if (detail.set.filesCount > 0) broadcast()
    }
    return detail
  } catch (error) {
    log.warn('计算改动失败', { sessionId: session.id, error: String(error) })
    return null
  }
}

export function listSets(): ReturnType<typeof listChangeSets> {
  return listChangeSets()
}

export function getSet(id: string): ChangeSetDetail | null {
  return getChangeSet(id)
}

async function applyPatch(
  repoRoot: string,
  patch: string,
  reverse: boolean
): Promise<void> {
  const file = join(tmpdir(), `awp-change-${Date.now()}-${Math.random().toString(16).slice(2)}.patch`)
  writeFileSync(file, patch.endsWith('\n') ? patch : `${patch}\n`, 'utf8')
  try {
    await exec('git', ['apply', ...(reverse ? ['-R'] : []), '--whitespace=nowarn', '--recount', file], {
      cwd: repoRoot,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    })
  } finally {
    try {
      unlinkSync(file)
    } catch {
      /* ignore */
    }
  }
}

function fileHeader(patch: string): { header: string; hunks: string[] } {
  const lines = patch.split('\n')
  const header: string[] = []
  const hunks: string[] = []
  let current: string[] | null = null
  for (const line of lines) {
    if (line.startsWith('@@ ')) {
      if (current) hunks.push(current.join('\n'))
      current = [line]
    } else if (current) {
      current.push(line)
    } else {
      header.push(line)
    }
  }
  if (current) hunks.push(current.join('\n'))
  return { header: header.join('\n'), hunks }
}

function assertInside(root: string, relativePath: string): string {
  const full = join(root, relativePath)
  const normalizedRoot = root.replace(/\\/g, '/').toLowerCase()
  const normalizedFull = full.replace(/\\/g, '/').toLowerCase()
  if (!normalizedFull.startsWith(`${normalizedRoot}/`)) {
    throw new Error(`路径越界: ${relativePath}`)
  }
  return full
}

function setReviewed(file: ChangeFile, reviewed: ChangeFile['reviewed']): ChangeHunk[] {
  return file.hunks.map((hunk) => ({ ...hunk, status: reviewed }))
}

export async function acceptFile(fileId: number): Promise<ChangeSetDetail> {
  const file = getChangeFile(fileId)
  if (!file) throw new Error('文件改动不存在')
  updateFileReview(fileId, 'accepted', setReviewed(file, 'accepted'))
  const set = getChangeSetForFile(fileId)
  broadcast()
  return getChangeSet(set?.id ?? '')!
}

export async function revertFile(fileId: number): Promise<ChangeSetDetail> {
  const file = getChangeFile(fileId)
  if (!file) throw new Error('文件改动不存在')
  const set = getChangeSetForFile(fileId)
  if (!set) throw new Error('改动集合不存在')
  if (!set.repoRoot) throw new Error('非 Git 工作区暂不支持回滚')

  if (file.status === 'added') {
    const full = assertInside(set.repoRoot, file.path)
    try {
      await unlink(full)
    } catch (error) {
      throw new Error(`删除新增文件失败: ${String(error)}`)
    }
  } else if (file.status === 'deleted') {
    await exec('git', ['checkout', set.baseRef ?? 'HEAD', '--', file.path], {
      cwd: set.repoRoot,
      windowsHide: true
    })
  } else {
    if (!file.patch) throw new Error('该文件没有可回滚的文本 patch')
    await applyPatch(set.repoRoot, file.patch, true)
  }

  updateFileReview(fileId, 'reverted', setReviewed(file, 'reverted'))
  log.info('回滚文件', { fileId, path: file.path, status: file.status })
  broadcast()
  return getChangeSet(set.id)!
}

export async function acceptHunk(fileId: number, hunkIndex: number): Promise<ChangeSetDetail> {
  const file = getChangeFile(fileId)
  if (!file) throw new Error('文件改动不存在')
  const hunks = file.hunks.map((hunk) =>
    hunk.index === hunkIndex ? { ...hunk, status: 'accepted' as const } : hunk
  )
  const reviewed = hunks.every((hunk) => hunk.status === 'accepted') ? 'accepted' : 'pending'
  updateFileReview(fileId, reviewed, hunks)
  const set = getChangeSetForFile(fileId)
  broadcast()
  return getChangeSet(set?.id ?? '')!
}

export async function revertHunk(fileId: number, hunkIndex: number): Promise<ChangeSetDetail> {
  const file = getChangeFile(fileId)
  if (!file) throw new Error('文件改动不存在')
  const set = getChangeSetForFile(fileId)
  if (!set) throw new Error('改动集合不存在')
  if (!set.repoRoot) throw new Error('非 Git 工作区暂不支持 hunk 回滚')
  if (file.status === 'added' || file.status === 'deleted') {
    throw new Error('新增 / 删除文件请使用文件级回滚')
  }
  if (!file.patch) throw new Error('该文件没有可回滚的文本 patch')
  const target = file.hunks.find((hunk) => hunk.index === hunkIndex)
  if (!target) throw new Error('hunk 不存在')
  const { header, hunks } = fileHeader(file.patch)
  const body = hunks[hunkIndex]
  if (!body) throw new Error('hunk 片段不存在')
  await applyPatch(set.repoRoot, `${header}\n${body}`, true)

  const updated = file.hunks.map((hunk) =>
    hunk.index === hunkIndex ? { ...hunk, status: 'reverted' as const } : hunk
  )
  const reviewed = updated.every((hunk) => hunk.status === 'reverted') ? 'reverted' : 'pending'
  updateFileReview(fileId, reviewed, updated)
  log.info('回滚 hunk', { fileId, hunkIndex, path: file.path })
  broadcast()
  return getChangeSet(set.id)!
}

/** 手动刷新：优先按 changeSetId，其次 sessionId */
export async function refreshChanges(input: {
  changeSetId?: string
  sessionId?: string
}): Promise<ChangeSetDetail | null> {
  const sessionId =
    input.sessionId ??
    (input.changeSetId?.startsWith('cs:') ? input.changeSetId.slice(3) : null)
  if (!sessionId) {
    const set = input.changeSetId ? getChangeSet(input.changeSetId) : null
    if (!set?.set.sessionId) return null
    const { getSession } = await import('../db/repositories')
    const session = getSession(set.set.sessionId)
    return session ? refreshChangesForSession(session) : null
  }
  const { getSession } = await import('../db/repositories')
  const session = getSession(sessionId)
  return session ? refreshChangesForSession(session) : null
}

/** 删除会话时清理基线、改动集合与隐藏 ref */
export async function cleanupSessionChanges(sessionId: string, repoRoot?: string): Promise<void> {
  deleteChangeSetForSession(sessionId)
  deleteBaseline(sessionId)
  if (repoRoot) {
    try {
      await exec('git', ['update-ref', '-d', `refs/awp/sessions/${sessionId}`], {
        cwd: repoRoot,
        windowsHide: true
      })
    } catch {
      /* ref 可能不存在 */
    }
  }
  broadcast()
}

/** 校验工作区是否 Git；供 UI / 诊断使用 */
export async function isGitWorkspace(cwd: string): Promise<boolean> {
  return (await detectGitRoot(cwd)) !== null
}

export { MAX_PATCH_BYTES }
