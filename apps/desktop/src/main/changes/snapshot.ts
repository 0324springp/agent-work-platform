import { execFile } from 'node:child_process'
import { readFile, readdir, stat, writeFile, mkdir, unlink, rmdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { createLogger } from '../logger'
import type { ParsedChanges, ParsedFile, ParsedHunk } from './git'

const exec = promisify(execFile)
const log = createLogger('changes-snapshot')

/** 单个文件参与内容快照的上限 */
const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024
/** 单次会话参与内容快照的总字节上限 */
const MAX_SNAPSHOT_TOTAL_BYTES = 16 * 1024 * 1024
/** 遍历深度与文件数上限 */
const MAX_SNAPSHOT_FILES = 20_000

const IGNORED_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'target', '.next'])

export interface SnapshotEntry {
  path: string
  size: number
  mtime: number
}

export interface SnapshotCapture {
  entries: SnapshotEntry[]
  /** 文本文件的内容：绝对路径 -> 原文 */
  contents: Map<string, string>
}

function isProbablyBinary(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, 8000)
  for (let i = 0; i < limit; i += 1) if (buffer[i] === 0) return true
  return false
}

async function walk(
  root: string,
  entries: SnapshotEntry[],
  contents: Map<string, string>,
  depth = 0,
  budget: { total: number }
): Promise<void> {
  if (depth > 12 || entries.length >= MAX_SNAPSHOT_FILES) return
  let items
  try {
    items = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const item of items) {
    if (entries.length >= MAX_SNAPSHOT_FILES) return
    if (IGNORED_DIRS.has(item.name)) continue
    const full = join(root, item.name)
    if (item.isDirectory()) {
      await walk(full, entries, contents, depth + 1, budget)
      continue
    }
    if (!item.isFile()) continue
    try {
      const info = await stat(full)
      entries.push({ path: full, size: info.size, mtime: info.mtimeMs })
      // 只留文本内容：二进制与过大的文件不参与快照
      if (info.size === 0 || info.size > MAX_SNAPSHOT_FILE_BYTES) continue
      if (budget.total + info.size > MAX_SNAPSHOT_TOTAL_BYTES) continue
      const buffer = await readFile(full)
      if (isProbablyBinary(buffer)) continue
      contents.set(full, buffer.toString('utf8'))
      budget.total += info.size
    } catch {
      /* 文件在读取期间消失，忽略 */
    }
  }
}

/**
 * 采集非 Git 工作区的快照：文件清单 + 文本内容。
 * 有了内容才能算出真正的 diff，也才能回滚。
 */
export async function captureWorkspaceSnapshot(cwd: string): Promise<SnapshotCapture> {
  const entries: SnapshotEntry[] = []
  const contents = new Map<string, string>()
  await walk(cwd, entries, contents, 0, { total: 0 })
  return { entries, contents }
}

/* --------------------------- 用 git 生成 unified diff --------------------------- */

/**
 * git diff --no-index 可以对任意两个文件生成标准 unified diff，
 * 比自己实现行级 diff 更可靠（行尾处理、\ No newline 等细节都交给 git）。
 */
async function gitNoIndexDiff(oldPath: string, newPath: string): Promise<string> {
  try {
    const result = await exec(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-index',
        '--unified=3',
        '--no-color',
        '--no-ext-diff',
        oldPath,
        newPath
      ],
      { windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }
    )
    return result.stdout
  } catch (error) {
    // git diff --no-index 在两个文件有差异时退出码是 1，
    // 但 stdout 里仍然是完整的 patch —— 不能当成失败丢掉
    const stdout = (error as { stdout?: string }).stdout
    if (typeof stdout === 'string' && stdout.trim()) return stdout
    throw error
  }
}

/** 把 git 生成的临时路径改写成真实相对路径 */
function rewriteHeaders(diff: string, relPath: string, deleted: boolean): string {
  const lines = diff.split('\n')
  const out = lines.map((line) => {
    if (line.startsWith('diff --git ')) return 'diff --git a/' + relPath + ' b/' + relPath
    if (line.startsWith('--- a/')) return '--- a/' + relPath
    if (line.startsWith('+++ b/')) return deleted ? '+++ /dev/null' : '+++ b/' + relPath
    return line
  })
  return out.join('\n')
}

/** 从 unified diff 里解析 hunk 头 */
function parseHunks(diff: string): ParsedHunk[] {
  const hunks: ParsedHunk[] = []
  let current: ParsedHunk | null = null
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@ ')) {
      current = { header: line.trim(), additions: 0, deletions: 0 }
      hunks.push(current)
    } else if (current) {
      if (line.startsWith('+') && !line.startsWith('+++')) current.additions += 1
      else if (line.startsWith('-') && !line.startsWith('---')) current.deletions += 1
    }
  }
  return hunks
}

let tempCounter = 0

/** 清理临时目录：里面只有我们自己写的两个文件 */
async function cleanupTempDir(dir: string, files: string[]): Promise<void> {
  for (const file of files) {
    await unlink(file).catch(() => undefined)
  }
  await rmdir(dir).catch(() => undefined)
}

/**
 * 生成「基线内容 → 当前内容」的 unified diff。
 * oldContent 为 null 表示文件是新增的；newContent 为 null 表示文件被删除。
 */
async function buildDiff(
  relPath: string,
  oldContent: string | null,
  newContent: string | null
): Promise<{ patch: string | null; hunks: ParsedHunk[] } | null> {
  const dir = join(tmpdir(), 'awp-snap-' + process.pid + '-' + Date.now() + '-' + tempCounter++)
  const oldFile = join(dir, 'old')
  const newFile = join(dir, 'new')
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(oldFile, oldContent ?? '', 'utf8')
    await writeFile(newFile, newContent ?? '', 'utf8')
    const diff = await gitNoIndexDiff(oldFile, newFile)
    if (!diff.trim()) return null
    const deleted = newContent === null
    const patch = rewriteHeaders(diff, relPath, deleted)
    return { patch, hunks: parseHunks(patch) }
  } catch (error) {
    log.debug('生成快照 diff 失败', { relPath, error: String(error) })
    return null
  } finally {
    await cleanupTempDir(dir, [oldFile, newFile])
  }
}

/**
 * 计算非 Git 工作区相对基线的改动。
 * 与旧实现相比：现在能给出真实 patch，审阅界面可以逐 hunk 看改动。
 */
export async function computeSnapshotChanges(
  cwd: string,
  baseline: SnapshotEntry[],
  contents: Map<string, string>
): Promise<ParsedChanges> {
  const previous = new Map(baseline.map((entry) => [entry.path, entry]))
  const current = await captureWorkspaceSnapshot(cwd)
  const files: ParsedFile[] = []

  for (const entry of current.entries) {
    const before = previous.get(entry.path)
    const relPath = relative(cwd, entry.path).split(sep).join('/')
    const oldContent = contents.get(entry.path) ?? null
    const newContent = current.contents.get(entry.path) ?? null

    if (before && oldContent !== null && newContent !== null) {
      // 内容没变就跳过，避免为没动过的文件白跑一次 diff
      if (oldContent === newContent) continue
    } else if (
      before &&
      oldContent === null &&
      newContent === null &&
      before.size === entry.size &&
      before.mtime === entry.mtime
    ) {
      // 双方都没有内容快照，退回 mtime 判断
      continue
    }

    const status = before ? 'modified' : 'added'
    const diff = await buildDiff(relPath, oldContent, newContent)
    files.push({
      path: relPath,
      oldPath: null,
      status,
      additions: diff?.hunks.reduce((sum, hunk) => sum + hunk.additions, 0) ?? 0,
      deletions: diff?.hunks.reduce((sum, hunk) => sum + hunk.deletions, 0) ?? 0,
      patch: diff?.patch ?? null,
      hunks: diff?.hunks ?? [],
      binary: false
    })
  }

  // 基线里有、现在没了的文件 = 删除
  const currentPaths = new Set(current.entries.map((entry) => entry.path))
  for (const entry of baseline) {
    if (currentPaths.has(entry.path)) continue
    const relPath = relative(cwd, entry.path).split(sep).join('/')
    const oldContent = contents.get(entry.path) ?? null
    const diff = await buildDiff(relPath, oldContent, null)
    files.push({
      path: relPath,
      oldPath: null,
      status: 'deleted',
      additions: 0,
      deletions: diff?.hunks.reduce((sum, hunk) => sum + hunk.deletions, 0) ?? 0,
      patch: diff?.patch ?? null,
      hunks: diff?.hunks ?? [],
      binary: false
    })
  }

  return {
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0)
  }
}

/**
 * 把基线内容写回磁盘（非 Git 工作区的文件级回滚）。
 * content 为 null 表示文件在基线时不存在，回滚就是删掉它。
 */
export async function restoreSnapshotFile(
  cwd: string,
  relPath: string,
  content: string | null
): Promise<void> {
  const full = join(cwd, relPath)
  if (content === null) {
    await unlink(full).catch(() => undefined)
    return
  }
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, content, 'utf8')
}

/**
 * 在非 Git 工作区里反向应用一个 patch（hunk 级回滚）。
 * git apply 在仓库之外也能工作，只要 patch 里的路径相对于 cwd。
 */
export async function applyReversePatch(cwd: string, patch: string): Promise<void> {
  const file = join(tmpdir(), 'awp-snap-patch-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '.patch')
  await writeFile(file, patch.endsWith('\n') ? patch : patch + '\n', 'utf8')
  try {
    await exec(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '-R', '--recount', '--whitespace=nowarn', file],
      { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
    )
  } finally {
    await unlink(file).catch(() => undefined)
  }
}