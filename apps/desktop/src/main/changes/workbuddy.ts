import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChangeFileStatus } from '@awp/core'
import { createLogger } from '../logger'
import { getDb } from '../db'
import { upsertChangeSet } from '../db/change-repo'
import { expandTemplate } from '../agents/detect'
import type { ParsedChanges, ParsedFile, ParsedHunk } from './git'

const log = createLogger('changes-workbuddy')

interface WbFile {
  filePath: string
  action: 'create' | 'modify' | 'delete' | string
  additions?: number
  deletions?: number
  hunks?: Array<{
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: string[]
  }>
}

interface WbChange {
  id: string
  conversationId?: string
  summary?: string
  files?: WbFile[]
  additions?: number
  deletions?: number
  createdAt?: number
  detailRef?: string
}

interface WbIndex {
  changes?: WbChange[]
}

function stableId(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 20)
}

function toPosix(value: string): string {
  return value.replace(/\\/g, '/')
}

function statusOf(action: WbFile['action']): ChangeFileStatus {
  if (action === 'create') return 'added'
  if (action === 'delete') return 'deleted'
  return 'modified'
}

function buildPatch(file: WbFile): { patch: string | null; hunks: ParsedHunk[] } {
  if (!Array.isArray(file.hunks) || file.hunks.length === 0) return { patch: null, hunks: [] }
  const path = toPosix(file.filePath)
  const header = [`diff --git a/${path} b/${path}`]
  if (file.action === 'create') header.push('new file mode 100644')
  if (file.action === 'delete') header.push('deleted file mode 100644')
  header.push(file.action === 'create' ? '--- /dev/null' : `--- a/${path}`)
  header.push(file.action === 'delete' ? '+++ /dev/null' : `+++ b/${path}`)
  const hunks: ParsedHunk[] = []
  const lines: string[] = [...header]
  for (const hunk of file.hunks) {
    const headerLine = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
    hunks.push({
      header: headerLine,
      additions: hunk.lines.filter((line) => line.startsWith('+')).length,
      deletions: hunk.lines.filter((line) => line.startsWith('-')).length
    })
    lines.push(headerLine, ...hunk.lines)
  }
  return { patch: lines.join('\n'), hunks }
}

async function readDetail(
  detailDir: string,
  detailRef: string | undefined,
  signal: AbortSignal
): Promise<WbFile[] | null> {
  if (!detailRef) return null
  const full = join(detailDir, detailRef)
  if (!existsSync(full)) return null
  try {
    const parsed = JSON.parse(await readFile(full, { encoding: 'utf8', signal })) as { change?: WbChange }
    return parsed.change?.files ?? null
  } catch {
    return null
  }
}

function commonRoot(files: WbFile[]): string {
  const paths = files.map((file) => file.filePath)
  if (paths.length === 0) return ''
  const first = toPosix(paths[0])
  const idx = first.lastIndexOf('/')
  return idx > 0 ? paths[0].slice(0, idx).replace(/\\/g, '/') : ''
}

async function importOne(
  sessionId: string,
  indexPath: string,
  detailDir: string,
  now: number,
  signal: AbortSignal
): Promise<number> {
  let index: WbIndex
  try {
    index = JSON.parse(await readFile(indexPath, { encoding: 'utf8', signal })) as WbIndex
  } catch {
    return 0
  }
  signal.throwIfAborted()
  const changes = index.changes ?? []
  let imported = 0
  const archived = getDb()
    .prepare('SELECT title, cwd FROM archived_sessions WHERE id = ?')
    .get(`workbuddy:${sessionId}`) as { title: string; cwd: string | null } | undefined

  for (const change of changes) {
    const detailFiles = await readDetail(detailDir, change.detailRef, signal)
    signal.throwIfAborted()
    const rawFiles = detailFiles ?? change.files ?? []
    if (rawFiles.length === 0) continue
    const files: ParsedFile[] = rawFiles.map((file) => {
      const { patch, hunks } = buildPatch(file)
      return {
        path: toPosix(file.filePath),
        oldPath: null,
        status: statusOf(file.action),
        additions: file.additions ?? hunks.reduce((sum, hunk) => sum + hunk.additions, 0),
        deletions: file.deletions ?? hunks.reduce((sum, hunk) => sum + hunk.deletions, 0),
        patch,
        hunks,
        binary: false
      }
    })
    const parsed: ParsedChanges = {
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    }
    const id = `wb:${stableId(change.id)}`
    const title =
      archived?.title?.trim() ||
      (change.summary
        ? `WorkBuddy · ${change.summary}`
        : `WorkBuddy · ${new Date(change.createdAt ?? now).toLocaleString()}`)
    upsertChangeSet({
      id,
      sessionId: null,
      archiveSessionId: `workbuddy:${sessionId}`,
      agentId: 'workbuddy',
      workspaceId: null,
      repoRoot: '',
      cwd: archived?.cwd ?? commonRoot(rawFiles),
      source: 'workbuddy',
      baseRef: null,
      title,
      now: change.createdAt ?? now,
      changes: parsed
    })
    imported += 1
  }
  return imported
}

/**
 * 读取 WorkBuddy 的 changes-index / changes-detail，转成只读 ChangeSet。
 * 这些是历史快照，repoRoot 为空，不提供回滚（当前文件可能已被后续会话改动）。
 */
export async function importWorkBuddyChanges(signal: AbortSignal): Promise<number> {
  signal.throwIfAborted()
  const home = expandTemplate('%USERPROFILE%/.workbuddy')
  const indexDir = join(home, 'changes-index')
  const detailDir = join(home, 'changes-detail')
  if (!existsSync(indexDir)) return 0
  let files: string[]
  try {
    files = await readdir(indexDir)
  } catch {
    return 0
  }
  let imported = 0
  const now = Date.now()
  for (const name of files) {
    signal.throwIfAborted()
    if (!name.toLowerCase().endsWith('.json')) continue
    const sessionId = name.slice(0, -5)
    const full = join(indexDir, name)
    try {
      const info = await stat(full)
      signal.throwIfAborted()
      if (!info.isFile() || info.size > 8 * 1024 * 1024) continue
      imported += await importOne(sessionId, full, join(detailDir, sessionId), now, signal)
    } catch (error) {
      if (signal.aborted) return 0
      log.debug('WorkBuddy 改动导入失败', { file: full, error: String(error) })
    }
  }
  if (imported > 0) log.info('WorkBuddy 改动导入完成', { changes: imported })
  return imported
}
