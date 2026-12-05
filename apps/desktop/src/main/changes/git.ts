import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { ChangeFileStatus, ChangeHunk } from '@awp/core'
import { createLogger } from '../logger'

const exec = promisify(execFile)
const log = createLogger('changes-git')

const MAX_DIFF_BUFFER = 32 * 1024 * 1024
const MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024
const MAX_SNAPSHOT_FILES = 20_000

export interface Baseline {
  repoRoot: string
  baseRef: string
  baseCommit: string | null
  untracked: string[]
  createdAt: number
}

export interface ParsedHunk {
  header: string
  additions: number
  deletions: number
}

export interface ParsedFile {
  path: string
  oldPath: string | null
  status: ChangeFileStatus
  additions: number
  deletions: number
  patch: string | null
  hunks: ParsedHunk[]
  binary: boolean
}

export interface ParsedChanges {
  files: ParsedFile[]
  additions: number
  deletions: number
}

function git(cwd: string, args: string[]): Promise<string> {
  return exec('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: MAX_DIFF_BUFFER,
    encoding: 'utf8'
  })
    .then((result) => result.stdout)
    .catch((error) => {
      // 改动过大时 git diff 会撑爆缓冲，原生报错对用户没有意义
      if (String((error as { code?: string })?.code ?? '') === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new Error(
          `git 输出超过 ${Math.round(MAX_DIFF_BUFFER / 1048576)} MB 上限，改动过大无法生成 diff`
        )
      }
      throw error
    })
}

/** 找到 Git 仓库根目录；非 Git 工作区返回 null */
export async function detectGitRoot(cwd: string): Promise<string | null> {
  if (!existsSync(cwd)) return null
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
    return root || null
  } catch {
    return null
  }
}

/**
 * 用 `git stash create` 生成一个不改变工作区的提交，并挂到隐藏 ref。
 * 这样既能拿到「会话开始时的完整工作树」，又不会动用户 index / stash 列表。
 */
export async function captureGitBaseline(
  sessionId: string,
  cwd: string
): Promise<Baseline | null> {
  const repoRoot = await detectGitRoot(cwd)
  if (!repoRoot) return null
  try {
    const head = (await git(repoRoot, ['rev-parse', 'HEAD'])).trim()
    let baseCommit = head
    try {
      const stash = (await git(repoRoot, ['stash', 'create', `awp-baseline-${sessionId}`])).trim()
      if (stash) baseCommit = stash
    } catch {
      // 空仓库 / 初始提交前：退回 HEAD（可能不存在）
    }
    const baseRef = `refs/awp/sessions/${sessionId}`
    await git(repoRoot, ['update-ref', baseRef, baseCommit])
    const untrackedRaw = await git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
    const untracked = untrackedRaw.split('\0').filter(Boolean)
    log.info('捕获 Git 基线', { sessionId, repoRoot, baseRef, untracked: untracked.length })
    return { repoRoot, baseRef, baseCommit, untracked, createdAt: Date.now() }
  } catch (error) {
    log.warn('捕获 Git 基线失败', { sessionId, cwd, error: String(error) })
    return null
  }
}

function unquotePath(raw: string): string {
  let value = raw.trim()
  if (value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return value
}

function stripPrefix(raw: string): string {
  const value = unquotePath(raw)
  if (value === '/dev/null') return value
  return value.replace(/^[ab]\//, '')
}

function splitFileSections(text: string): string[] {
  const lines = text.split('\n')
  const sections: string[] = []
  let current: string[] = []
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current.length > 0) sections.push(current.join('\n'))
      current = [line]
    } else if (current.length > 0) {
      current.push(line)
    }
  }
  if (current.length > 0) sections.push(current.join('\n'))
  return sections.filter((section) => section.trim().length > 0)
}

function parseSection(section: string): ParsedFile | null {
  const lines = section.split('\n')
  let oldPath: string | null = null
  let newPath: string | null = null
  let renameFrom: string | null = null
  let renameTo: string | null = null
  let binary = false
  let additions = 0
  let deletions = 0
  const hunks: ParsedHunk[] = []
  let currentHunk: ParsedHunk | null = null

  for (const line of lines) {
    if (line.startsWith('--- ')) oldPath = stripPrefix(line.slice(4))
    else if (line.startsWith('+++ ')) newPath = stripPrefix(line.slice(4))
    else if (line.startsWith('rename from ')) renameFrom = unquotePath(line.slice(12))
    else if (line.startsWith('rename to ')) renameTo = unquotePath(line.slice(10))
    else if (line.startsWith('Binary files ')) binary = true
    else if (line.startsWith('@@ ')) {
      currentHunk = { header: line.trim(), additions: 0, deletions: 0 }
      hunks.push(currentHunk)
    } else if (currentHunk) {
      if (line.startsWith('+')) {
        if (!line.startsWith('+++')) {
          additions += 1
          currentHunk.additions += 1
        }
      } else if (line.startsWith('-')) {
        if (!line.startsWith('---')) {
          deletions += 1
          currentHunk.deletions += 1
        }
      }
    }
  }

  const oldName = renameFrom ?? oldPath
  const newName = renameTo ?? newPath
  const path = newName && newName !== '/dev/null' ? newName : (oldName ?? '')
  if (!path || path === '/dev/null') return null

  let status: ChangeFileStatus = 'modified'
  if (oldPath === '/dev/null') status = 'added'
  else if (newPath === '/dev/null') status = 'deleted'
  else if (renameFrom && renameTo) status = 'renamed'

  return {
    path,
    oldPath:
      oldPath && oldPath !== '/dev/null' && oldPath !== path
        ? oldPath
        : renameFrom && renameFrom !== path
          ? renameFrom
          : null,
    status,
    additions,
    deletions,
    patch: binary ? null : section,
    hunks,
    binary
  }
}

export function patchForUntracked(
  path: string,
  content: string
): { patch: string; hunks: ParsedHunk[] } {
  const lines = content.split('\n')
  const hasTrailingNewline = content.endsWith('\n')
  if (hasTrailingNewline) lines.pop()
  const body = lines.map((line) => `+${line}`)
  if (!hasTrailingNewline && body.length > 0) body.push('\\ No newline at end of file')
  const header = [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    'index 0000000..0000000',
    '--- /dev/null',
    `+++ b/${path}`
  ]
  if (lines.length === 0) {
    return { patch: header.join('\n'), hunks: [] }
  }
  const hunkHeader = `@@ -0,0 +1,${lines.length} @@`
  return {
    patch: [...header, hunkHeader, ...body].join('\n'),
    hunks: [{ header: hunkHeader, additions: lines.length, deletions: 0 }]
  }
}

function isProbablyBinary(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, 8000)
  for (let i = 0; i < limit; i += 1) if (buffer[i] === 0) return true
  return false
}

/** 计算相对基线的改动；untracked 文件由基线快照过滤后生成新增 patch */
export async function computeGitChanges(baseline: Baseline): Promise<ParsedChanges> {
  const diffText = await git(baseline.repoRoot, [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--unified=3',
    '--find-renames',
    baseline.baseRef
  ])
  const files = splitFileSections(diffText)
    .map(parseSection)
    .filter((file): file is ParsedFile => file !== null)

  const baselineUntracked = new Set(baseline.untracked.map((path) => path.replace(/\\/g, '/')))
  let untrackedRaw = ''
  try {
    untrackedRaw = await git(baseline.repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
  } catch {
    untrackedRaw = ''
  }
  for (const relativePath of untrackedRaw.split('\0').filter(Boolean)) {
    if (baselineUntracked.has(relativePath.replace(/\\/g, '/'))) continue
    const full = join(baseline.repoRoot, relativePath)
    try {
      const info = await stat(full)
      if (!info.isFile() || info.size > MAX_UNTRACKED_FILE_BYTES) continue
      const buffer = await readFile(full)
      if (isProbablyBinary(buffer)) {
        files.push({
          path: relativePath.replace(/\\/g, '/'),
          oldPath: null,
          status: 'added',
          additions: 0,
          deletions: 0,
          patch: null,
          hunks: [],
          binary: true
        })
        continue
      }
      const { patch, hunks } = patchForUntracked(relativePath.replace(/\\/g, '/'), buffer.toString('utf8'))
      files.push({
        path: relativePath.replace(/\\/g, '/'),
        oldPath: null,
        status: 'added',
        additions: hunks[0]?.additions ?? 0,
        deletions: 0,
        patch,
        hunks,
        binary: false
      })
    } catch {
      // 文件在读取期间被删除，忽略
    }
  }

  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  return { files, additions, deletions }
}

/* ------------------------- 非 Git 工作区：mtime 快照 ------------------------ */

export interface SnapshotEntry {
  path: string
  size: number
  mtime: number
}

async function walkFiles(root: string, out: SnapshotEntry[], depth = 0): Promise<void> {
  if (depth > 12 || out.length >= MAX_SNAPSHOT_FILES) return
  const { readdir } = await import('node:fs/promises')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_SNAPSHOT_FILES) return
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = join(root, entry.name)
    if (entry.isDirectory()) await walkFiles(full, out, depth + 1)
    else if (entry.isFile()) {
      try {
        const info = await stat(full)
        out.push({ path: full, size: info.size, mtime: info.mtimeMs })
      } catch {
        /* ignore */
      }
    }
  }
}

export async function snapshotWorkspace(cwd: string): Promise<SnapshotEntry[]> {
  const out: SnapshotEntry[] = []
  await walkFiles(cwd, out)
  return out
}

export async function computeSnapshotChanges(
  cwd: string,
  baseline: SnapshotEntry[]
): Promise<ParsedChanges> {
  const previous = new Map(baseline.map((entry) => [entry.path, entry]))
  const current: SnapshotEntry[] = []
  await walkFiles(cwd, current)
  const files: ParsedFile[] = []
  for (const entry of current) {
    const before = previous.get(entry.path)
    if (before && before.size === entry.size && before.mtime === entry.mtime) continue
    files.push({
      path: relative(cwd, entry.path).split(sep).join('/'),
      oldPath: null,
      status: before ? 'modified' : 'added',
      additions: 0,
      deletions: 0,
      patch: null,
      hunks: [],
      binary: false
    })
  }
  for (const entry of baseline) {
    if (current.some((item) => item.path === entry.path)) continue
    files.push({
      path: relative(cwd, entry.path).split(sep).join('/'),
      oldPath: null,
      status: 'deleted',
      additions: 0,
      deletions: 0,
      patch: null,
      hunks: [],
      binary: false
    })
  }
  return { files, additions: 0, deletions: 0 }
}

/** 把 hunk 状态JSON 提升为 ChangeHunk[] */
export function hunksToJson(hunks: ParsedHunk[]): ChangeHunk[] {
  return hunks.map((hunk, index) => ({
    index,
    header: hunk.header,
    additions: hunk.additions,
    deletions: hunk.deletions,
    status: 'pending'
  }))
}
