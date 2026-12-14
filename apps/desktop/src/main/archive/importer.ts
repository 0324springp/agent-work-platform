import { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type {
  ArchiveSourceKind,
  ArchiveStatus,
  ArchivedEvent,
  ArchivedSession
} from '@awp/core'
import { IPC } from '@awp/core'
import { getParser } from '@awp/parsers'
import { createLogger } from '../logger'
import {
  getArchivedSourceState,
  listArchivedSessions,
  pruneArchive,
  removeArchivedSession,
  replaceArchiveEvents,
  upsertArchivedSession
} from '../db/archive-repo'
import { ensureWorkspaceByPath, getSetting, setSetting } from '../db/repositories'
import { autoLinkSessions } from '../history/service'
import { importAllArchiveChanges, importArchiveChanges } from '../changes/archive'
import { discoverArchiveSources, archiveWatchRoots, MAX_SOURCE_BYTES } from './sources'
import { importOpenCodeDb } from './opencode'
import { importZCodeDb } from './zcode'
import { decompressZstdFrames, looksLikeZstd } from './zstd'

const log = createLogger('archive')

/** 需要直接读 SQLite 的 Agent 适配器（parserId → 导入函数） */
const SQLITE_IMPORTERS: Record<
  string,
  (dbPath: string, dbStat: { mtime: number; size: number }) => Promise<number>
> = {
  opencode: importOpenCodeDb,
  zcode: importZCodeDb
}

/** 各 SQLite 源的增量标记（mtime:size），避免每次启动重扫大库 */
function sqliteMarkerKey(parserId: string): string {
  return parserId === 'opencode' ? 'archive.opencode.source' : `archive.sqlite.${parserId}.source`
}
const SQLITE_MARKER_KEYS = ['archive.opencode.source', 'archive.sqlite.zcode.source']

/** 默认保留窗口：一年 / 单会话 2 万条事件 */
const RETENTION_DAYS = 365
const MAX_EVENTS_PER_SESSION = 20_000

/** 归一化规则变化时递增，触发所有源文件重新导入 */
const PARSER_VERSION = 5

let status: ArchiveStatus = {
  running: false,
  scanned: 0,
  imported: 0,
  skipped: 0,
  failed: 0,
  currentSource: null,
  lastImportAt: null,
  lastError: null
}

let watchers: FSWatcher[] = []
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pending = false
let started = false

function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function emitProgress(): void {
  broadcast(IPC.evtArchiveProgress, status)
}

function emitChanged(): void {
  broadcast(IPC.evtArchiveChanged)
}

export function getArchiveStatus(): ArchiveStatus {
  return status
}

function sourceKindOf(path: string, buffer: Buffer): ArchiveSourceKind {
  if (path.toLowerCase().endsWith('.zstd') || looksLikeZstd(buffer)) return 'jsonl-zstd'
  if (path.toLowerCase().endsWith('.db') || path.toLowerCase().endsWith('.sqlite')) return 'sqlite'
  return 'jsonl'
}

function fallbackId(agentId: string, sourcePath: string): string {
  const digest = createHash('sha1').update(sourcePath.toLowerCase()).digest('hex').slice(0, 16)
  return `${agentId}:${digest}`
}

function payloadToRaw(value: unknown): string | null {
  if (value === undefined || value === null) return null
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text
  } catch {
    return null
  }
}

async function importOne(
  source: {
    path: string
    agentId: string
    parserId: string
    kind: 'file' | 'sqlite-db'
  },
  force: boolean
): Promise<'imported' | 'skipped'> {
  if (source.kind === 'sqlite-db') return 'skipped'
  const info = await stat(source.path)
  const previous = getArchivedSourceState(source.path)
  if (!force && previous && previous.mtime === info.mtimeMs && previous.bytes === info.size) {
    return 'skipped'
  }
  if (info.size > MAX_SOURCE_BYTES) return 'skipped'

  const parser = getParser(source.parserId)
  if (!parser) return 'skipped'

  const buffer = await readFile(source.path)
  const kind = sourceKindOf(source.path, buffer)
  if (kind === 'sqlite') return 'skipped'

  let text: string
  if (kind === 'jsonl-zstd') {
    text = decompressZstdFrames(buffer)
  } else {
    text = buffer.toString('utf8')
  }

  const parsed = parser.parse({ text, sourcePath: source.path, agentId: source.agentId })
  if (!parsed) return 'skipped'

  const now = Date.now()
  const id = parsed.sourceId
    ? `${parsed.agentId}:${parsed.sourceId}`
    : fallbackId(parsed.agentId, source.path)
  const workspaceId =
    parsed.cwd && existsSync(parsed.cwd) ? ensureWorkspaceByPath(parsed.cwd).id : null
  const events: Array<Omit<ArchivedEvent, 'id'>> = parsed.events.map((event) => ({
    sessionId: id,
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    role: event.role ?? null,
    text: event.text,
    toolName: event.toolName ?? null,
    payloadRaw: payloadToRaw(event.payloadRaw)
  }))

  const record: ArchivedSession = {
    id,
    agentId: parsed.agentId,
    workspaceId,
    title: parsed.title || basename(source.path),
    cwd: parsed.cwd,
    sourcePath: source.path,
    sourceKind: kind,
    model: parsed.model,
    startedAt: parsed.startedAt,
    endedAt: parsed.endedAt,
    messageCount: parsed.messageCount,
    eventCount: events.length,
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
    cost: parsed.cost,
    bytes: info.size,
    mtime: info.mtimeMs,
    importedAt: now
  }

  upsertArchivedSession(record)
  replaceArchiveEvents(id, events)
  log.debug('导入归档会话', {
    id,
    agent: parsed.agentId,
    events: events.length,
    source: source.path
  })
  // 归档会话里记录到的文件改动汇入审阅队列（只读）
  await importArchiveChanges(id)
  return 'imported'
}

const sleepTick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export async function runArchiveImport(agentId?: string): Promise<ArchiveStatus> {
  if (status.running) {
    pending = true
    return status
  }

  status = {
    ...status,
    running: true,
    scanned: 0,
    imported: 0,
    skipped: 0,
    failed: 0,
    currentSource: null,
    lastError: null
  }
  emitProgress()
  const startedAt = Date.now()

  try {
    const force = getSetting('archive.parserVersion') !== String(PARSER_VERSION)
    const sources = await discoverArchiveSources(agentId)
    for (const source of sources) {
      status.scanned += 1
      status.currentSource = source.path
      try {
        if (source.kind === 'sqlite-db') {
          const importer = SQLITE_IMPORTERS[source.parserId]
          if (!importer) {
            status.failed += 1
            status.lastError = `${basename(source.path)}: 未注册 SQLite 导入器 (${source.parserId})`
          } else {
            const info = await stat(source.path)
            const marker = `${info.mtimeMs}:${info.size}`
            const markerKey = sqliteMarkerKey(source.parserId)
            if (!force && getSetting(markerKey) === marker) {
              status.skipped += 1
            } else {
              const count = await importer(source.path, {
                mtime: info.mtimeMs,
                size: info.size
              })
              status.imported += Math.max(1, count)
              setSetting(markerKey, marker)
            }
          }
        } else {
          const result = await importOne(source, force)
          if (result === 'imported') status.imported += 1
          else status.skipped += 1
        }
      } catch (error) {
        status.failed += 1
        status.lastError = `${basename(source.path)}: ${String(error)}`
        log.warn('导入归档失败', { source: source.path, error: String(error) })
      }
      if (status.scanned % 5 === 0) emitProgress()
      await sleepTick()
    }

    // 源文件已被 Agent 删除 / 移走时，把归档条目一起清掉（只在全量扫描时做）
    let removed = 0
    if (!agentId) {
      for (const session of listArchivedSessions()) {
        // SQLite 归档的 sourcePath 形如 `<db>#<sessionId>`，检查 # 前的真实文件
        const sourceFile = session.sourcePath.includes('#')
          ? session.sourcePath.slice(0, session.sourcePath.indexOf('#'))
          : session.sourcePath
        if (!existsSync(sourceFile)) {
          removeArchivedSession(session.id)
          removed += 1
        }
      }
      if (removed > 0) {
        for (const key of SQLITE_MARKER_KEYS) setSetting(key, '')
      }
    }

    if (status.imported > 0 || removed > 0) {
      pruneArchive(RETENTION_DAYS, MAX_EVENTS_PER_SESSION)
      setSetting('archive.lastImportAt', String(Date.now()))
      setSetting('archive.parserVersion', String(PARSER_VERSION))
      emitChanged()
    }

    // 归档里可能出现了 live 会话对应的孪生记录，配对后两者不再重复展示
    const linked = autoLinkSessions()
    if (linked > 0) emitChanged()

    // 归档导入是增量的，没变化的会话文件会被跳过；
    // 这里补扫一遍，把归档会话里的文件改动送进审阅队列
    const archived = await importAllArchiveChanges()
    if (archived > 0) emitChanged()

    status.lastImportAt = Date.now()
    status.currentSource = null
    log.info('归档导入完成', {
      agentId: agentId ?? 'all',
      scanned: status.scanned,
      imported: status.imported,
      skipped: status.skipped,
      failed: status.failed,
      ms: Date.now() - startedAt
    })
  } catch (error) {
    status.lastError = String(error)
    log.error('归档扫描失败', { error: String(error) })
  } finally {
    status.running = false
    status.currentSource = null
    emitProgress()
    if (pending) {
      pending = false
      const timer = setTimeout(() => void runArchiveImport(), 500)
      timer.unref()
    }
  }

  return status
}

function scheduleImport(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void runArchiveImport()
  }, 1800)
}

function setupWatchers(): void {
  if (watchers.length > 0) return
  for (const root of archiveWatchRoots()) {
    if (!existsSync(root)) continue
    try {
      const watcher = watch(root, { recursive: true }, () => scheduleImport())
      watcher.on('error', (error) => log.debug('归档监听错误', { root, error: String(error) }))
      watchers.push(watcher)
      log.debug('监听归档目录', { root })
    } catch (error) {
      log.debug('无法监听归档目录', { root, error: String(error) })
    }
  }
}

/** 启动：先全量导入，再监听增量。失败不影响应用启动。 */
export async function startArchiveService(): Promise<void> {
  if (started) return
  started = true
  try {
    await runArchiveImport()
    setupWatchers()
  } catch (error) {
    log.warn('归档服务启动失败', { error: String(error) })
  }
}

export function stopArchiveService(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = null
  for (const watcher of watchers) watcher.close()
  watchers = []
  started = false
}
