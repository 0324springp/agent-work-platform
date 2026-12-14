import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { checkPathInside } from '@awp/core'
import type { GitChangeKind, GitCommitResult, GitFileDiff, GitFileEntry, GitStatus } from '@awp/core'
import { createLogger } from '../logger'
import { detectGitRoot, patchForUntracked } from './git'

const exec = promisify(execFile)
const log = createLogger('git-worktree')

const MAX_DIFF_BUFFER = 32 * 1024 * 1024

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: MAX_DIFF_BUFFER,
    encoding: 'utf8'
  })
  return result.stdout
}

function kindOf(code: string): GitChangeKind {
  if (code === '??') return 'untracked'
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflicted'
  if (code.includes('R')) return 'renamed'
  if (code.includes('A')) return 'added'
  if (code.includes('D')) return 'deleted'
  return 'modified'
}

function letterOf(kind: GitChangeKind): string {
  switch (kind) {
    case 'untracked':
      return 'U'
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'conflicted':
      return 'C'
    default:
      return 'M'
  }
}

function parseStatus(raw: string): GitFileEntry[] {
  const parts = raw.split('\0')
  const files: GitFileEntry[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    let oldPath: string | null = null
    if (code.includes('R') || code.includes('C')) {
      oldPath = parts[i + 1] ?? null
      i += 1
    }
    const kind = kindOf(code)
    files.push({
      path,
      oldPath,
      kind,
      code: letterOf(kind),
      additions: 0,
      deletions: 0
    })
  }
  return files
}

/**
 * 越界检查统一走 packages/core/src/paths.ts。
 *
 * 旧实现只做「前缀 + 小写」比较，`..` 不会归一，因此
 * `join(repoRoot, '../../outside')` 能绕过检查。新实现先归一再判定。
 * 对外错误文案保持不变（仍是「路径越界」）。
 */
function resolveInsideRepo(repoRoot: string, relativePath: string): string {
  const full = join(repoRoot, relativePath)
  const check = checkPathInside(full, repoRoot, { flavor: 'win32' })
  if (!check.ok) throw new Error('路径越界')
  return check.child.path
}

export async function statusForPath(cwd: string): Promise<GitStatus> {
  const repoRoot = await detectGitRoot(cwd)
  if (!repoRoot) throw new Error('当前目录不是 Git 仓库')
  const branchRaw = await git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
  const branch = branchRaw.trim() || '未提交'
  const raw = await git(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const files = parseStatus(raw)
  return { repoRoot, branch, files, additions: 0, deletions: 0 }
}

function countPatch(patch: string): { additions: number; deletions: number; binary: boolean } {
  let additions = 0
  let deletions = 0
  let binary = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('Binary files ')) binary = true
    else if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions, binary }
}

function isProbablyBinary(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, 8000)
  for (let i = 0; i < limit; i += 1) if (buffer[i] === 0) return true
  return false
}

export async function diffForFile(cwd: string, path: string): Promise<GitFileDiff> {
  const repoRoot = await detectGitRoot(cwd)
  if (!repoRoot) throw new Error('当前目录不是 Git 仓库')
  const relativePath = path.replace(/\\/g, '/')
  // 不允许路径逃出仓库根
  const full = resolveInsideRepo(repoRoot, relativePath)
  const statusRaw = await git(repoRoot, ['status', '--porcelain=v1', '-z', '--', relativePath])
  const untracked = statusRaw.startsWith('??')

  if (untracked) {
    if (!existsSync(full)) return { path: relativePath, patch: null, additions: 0, deletions: 0, binary: false }
    const info = statSync(full)
    if (!info.isFile() || info.size > 2 * 1024 * 1024) {
      return { path: relativePath, patch: null, additions: 0, deletions: 0, binary: true }
    }
    const buffer = readFileSync(full)
    if (isProbablyBinary(buffer)) {
      return { path: relativePath, patch: null, additions: 0, deletions: 0, binary: true }
    }
    const { patch } = patchForUntracked(relativePath, buffer.toString('utf8'))
    const counts = countPatch(patch)
    return { path: relativePath, patch, ...counts }
  }

  let patch = await git(repoRoot, [
    'diff',
    'HEAD',
    '--no-color',
    '--no-ext-diff',
    '--unified=3',
    '--find-renames',
    '--',
    relativePath
  ])
  if (!patch.trim()) {
    // 尚未产生 HEAD（空仓库）或仅暂存区变更
    patch = await git(repoRoot, [
      'diff',
      '--cached',
      '--no-color',
      '--unified=3',
      '--',
      relativePath
    ])
  }
  const counts = countPatch(patch)
  return { path: relativePath, patch: patch.trim() ? patch : null, ...counts }
}

export async function revertWorktreeFile(cwd: string, path: string): Promise<void> {
  const repoRoot = await detectGitRoot(cwd)
  if (!repoRoot) throw new Error('当前目录不是 Git 仓库')
  const relativePath = path.replace(/\\/g, '/')
  const full = resolveInsideRepo(repoRoot, relativePath)

  const statusRaw = await git(repoRoot, ['status', '--porcelain=v1', '-z', '--', relativePath])
  if (statusRaw.startsWith('??')) {
    unlinkSync(full)
    return
  }
  try {
    await git(repoRoot, ['restore', '--source=HEAD', '--staged', '--worktree', '--', relativePath])
  } catch {
    // 新加入 index 但 HEAD 中不存在：取消暂存并删除
    await git(repoRoot, ['rm', '-f', '--cached', '--', relativePath]).catch(() => '')
    if (existsSync(full)) unlinkSync(full)
  }
  log.info('撤销工作区文件', { repoRoot, path: relativePath })
}

export async function commitWorktree(cwd: string, message: string): Promise<GitCommitResult> {
  const repoRoot = await detectGitRoot(cwd)
  if (!repoRoot) throw new Error('当前目录不是 Git 仓库')
  await git(repoRoot, ['add', '-A'])
  try {
    await git(repoRoot, ['commit', '-m', message])
  } catch (error) {
    const text = String(error)
    if (text.includes('nothing to commit')) {
      return { ok: false, hash: null, summary: '没有可提交的改动' }
    }
    throw error
  }
  const hash = (await git(repoRoot, ['rev-parse', '--short', 'HEAD'])).trim()
  const summary = (await git(repoRoot, ['log', '-1', '--pretty=%s'])).trim()
  log.info('提交工作区改动', { repoRoot, hash, summary })
  return { ok: true, hash, summary }
}

/** 供 UI 展示的显示路径（相对仓库根） */
export function displayPath(repoRoot: string, path: string): string {
  return relative(repoRoot, join(repoRoot, path)).split(sep).join('/')
}
