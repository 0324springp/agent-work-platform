import { execFile } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow } from 'electron'
import { IPC, checkPathInside, type ChangeFile, type ChangeHunk, type ChangeSetDetail } from '@awp/core'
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
  detectGitRoot,
  type Baseline,
  type ParsedChanges,
  type SnapshotEntry
} from './git'
import {
  applyReversePatch,
  captureWorkspaceSnapshot,
  computeSnapshotChanges,
  restoreSnapshotFile
} from './snapshot'
import {
  deleteSnapshotFiles,
  loadSnapshotContent,
  loadSnapshotFiles,
  saveSnapshotFiles
} from '../db/snapshot-repo'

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
  // 非 Git：记录文件清单 + 文本内容，之后才能算 diff 与回滚
  const snapshot = await captureWorkspaceSnapshot(session.cwd)
  saveBaseline({
    sessionId: session.id,
    repoRoot: '',
    baseRef: 'snapshot',
    baseCommit: null,
    untracked: snapshot.entries,
    createdAt: Date.now()
  })
  saveSnapshotFiles(session.id, snapshot.entries, snapshot.contents)
  log.info('捕获文件快照基线', {
    sessionId: session.id,
    files: snapshot.entries.length,
    withContent: snapshot.contents.size
  })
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

/**
 * 判断新算出来的改动和库里已有的是否一致。
 * 运行中的会话每隔一段时间会重算一次，没有变化就不该写库、也不该广播。
 */
function sameAsStored(
  previous: { files: Array<{ path: string; status: string; patch: string | null; additions: number; deletions: number }> } | null,
  next: ParsedChanges
): boolean {
  if (!previous) return false
  if (previous.files.length !== next.files.length) return false
  const byPath = new Map(previous.files.map((file) => [file.path, file]))
  for (const file of next.files) {
    const prev = byPath.get(file.path)
    if (!prev) return false
    if (
      prev.status !== file.status ||
      prev.patch !== file.patch ||
      prev.additions !== file.additions ||
      prev.deletions !== file.deletions
    ) {
      return false
    }
  }
  return true
}

/** 重新计算某个会话的改动集合 */
export async function refreshChangesForSession(
  session: SessionRecord
): Promise<ChangeSetDetail | null> {
  const baselineRow = getBaseline(session.id)
  if (!baselineRow) return null
  const setId = setOf(session).id
  try {
    const stored = getChangeSet(setId)
    let changes
    if (baselineRow.repoRoot) {
      changes = await computeGitChanges(toGitBaseline(baselineRow))
    } else {
      const snapshot = loadSnapshotFiles(session.id)
      const entries =
        snapshot.entries.length > 0
          ? snapshot.entries
          : (baselineRow.untracked as SnapshotEntry[])
      changes = await computeSnapshotChanges(session.cwd, entries, snapshot.contents)
    }

    // 内容没变：不写库、不广播（运行中自动刷新会高频命中这里）
    if (sameAsStored(stored, changes)) return stored

    upsertChangeSet({
      id: setId,
      sessionId: session.id,
      agentId: session.agentId,
      workspaceId: session.workspaceId,
      repoRoot: baselineRow.repoRoot,
      cwd: session.cwd,
      source: baselineRow.repoRoot ? 'git' : 'snapshot',
      baseRef: baselineRow.repoRoot ? baselineRow.baseRef : null,
      title: session.title,
      changes
    })
    const detail = getChangeSet(setId)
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

/**
 * 越界检查统一走 packages/core/src/paths.ts。
 *
 * 旧实现只做「前缀 + 小写」比较，`..` 不会归一：
 * `join(root, '../../evil')` 拼出来仍以 root 开头，于是能绕过检查。
 * 新实现先归一再判定，`..` 逃逸、UNC 混用、盘符不同都会被拒。
 * 对外错误文案保持不变（仍是「路径越界: <相对路径>」）。
 */
function assertInside(root: string, relativePath: string): string {
  const full = join(root, relativePath)
  const check = checkPathInside(full, root, { flavor: 'win32' })
  if (!check.ok) throw new Error(`路径越界: ${relativePath}`)
  return check.child.path
}

function setReviewed(file: ChangeFile, reviewed: ChangeFile['reviewed']): ChangeHunk[] {
  return file.hunks.map((hunk) => ({ ...hunk, status: reviewed }))
}

/**
 * 非 Git 工作区的文件级回滚：把基线内容写回磁盘。
 * 基线里没有这个文件（会话期间新增的）就是把它删掉。
 */
async function revertSnapshotFile(
  set: { sessionId: string | null; cwd: string },
  file: ChangeFile
): Promise<void> {
  if (!set.sessionId) throw new Error('该改动集合缺少会话信息，无法回滚')
  const absolute = join(set.cwd, file.path)
  const content = loadSnapshotContent(set.sessionId, absolute)
  if (content === undefined) {
    throw new Error('该文件没有基线内容快照，无法回滚')
  }
  await restoreSnapshotFile(set.cwd, file.path, content)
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

  if (set.source === 'snapshot') {
    // 非 Git 工作区：直接把基线内容写回磁盘
    await revertSnapshotFile(set, file)
  } else {
    if (!set.repoRoot) throw new Error('该改动集合不支持回滚')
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
  if (file.status === 'added' || file.status === 'deleted') {
    throw new Error('新增 / 删除文件请使用文件级回滚')
  }
  if (!file.patch) throw new Error('该文件没有可回滚的文本 patch')
  const target = file.hunks.find((hunk) => hunk.index === hunkIndex)
  if (!target) throw new Error('hunk 不存在')
  const { header, hunks } = fileHeader(file.patch)
  const body = hunks[hunkIndex]
  if (!body) throw new Error('hunk 片段不存在')
  const patch = `${header}\n${body}`
  if (set.source === 'snapshot') {
    // 非 Git 工作区：反向应用 patch（路径相对于工作目录）
    await applyReversePatch(set.cwd, patch)
  } else {
    if (!set.repoRoot) throw new Error('该改动集合不支持回滚')
    await applyPatch(set.repoRoot, patch, true)
  }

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
  deleteSnapshotFiles(sessionId)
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
