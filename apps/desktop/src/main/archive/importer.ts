import { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type {
  ArchiveFileError,
  ArchiveSourceKind,
  ArchiveStatus,
  ArchivedEvent,
  ArchivedSession
} from '@awp/core'
import { IPC } from '@awp/core'
import { AGENT_MANIFESTS } from '@awp/registry'
import { DEFAULT_PARSE_LIMITS, getParser, parseFile, toRawPayload } from '@awp/parsers'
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
import { isArchiveReadAllowed } from '../privacy'
import { importWorkBuddyChanges } from '../changes/workbuddy'
import { notifyChangesChanged } from '../changes/service'
import { importAllArchiveChanges, importArchiveChanges } from '../changes/archive'
import { discoverArchiveSources, archiveWatchRoots } from './sources'
import { importOpenCodeDb, type ArchiveImportErrorReporter } from './opencode'
import { importZCodeDb } from './zcode'
import { importAntigravityGuiDb } from './antigravity-gui'
import { importMiniMaxGuiDb } from './minimax-code-gui'
import { importChatGptGuiDb } from './chatgpt-gui'
import { evaluateKimiOwnership, kimiDesktopEntryCanTakeOver } from './kimi'
import { decompressZstdFrames, looksLikeZstd } from './zstd'

const log = createLogger('archive')

/** 需要直接读 SQLite 的 Agent 适配器（parserId → 导入函数） */
const SQLITE_IMPORTERS: Record<
  string,
  (
    dbPath: string,
    dbStat: { mtime: number; size: number },
    now: number,
    onError?: ArchiveImportErrorReporter
  ) => Promise<number>
> = {
  opencode: importOpenCodeDb,
  zcode: importZCodeDb,
  'antigravity-gui': importAntigravityGuiDb,
  'minimax-code-gui': importMiniMaxGuiDb,
  'chatgpt-gui': importChatGptGuiDb
}

/** 各 SQLite 源的增量标记（mtime:size），避免每次启动重扫大库 */
function sqliteMarkerKey(parserId: string): string {
  return parserId === 'opencode' ? 'archive.opencode.source' : `archive.sqlite.${parserId}.source`
}
const SQLITE_MARKER_KEYS = [
  'archive.opencode.source',
  'archive.sqlite.zcode.source',
  'archive.sqlite.antigravity-gui.source',
  'archive.sqlite.minimax-code-gui.source',
  'archive.sqlite.chatgpt-gui.source'
]

/** 默认保留窗口：一年 / 单会话 2 万条事件 */
const RETENTION_DAYS = 365
const MAX_EVENTS_PER_SESSION = 20_000

/**
 * 归一化规则变化时递增，触发所有源文件重新导入。
 * 6：minimax-code / chatgpt 两个条目下线，来源改由 minimax-code-gui /
 * chatgpt-gui 接管 —— 归档里的 agentId 变了，必须整批重导，
 * 否则旧条目留下的会话记录会和新条目导入的记录重复。
 *
 * 下一次递增的触发条件（还没到）：桌面端条目（kimi-code-gui）接入 Kimi 历史源后，
 * 桌面端会话的归档标识会从 kimi-code-cli:<sessionId> 变成 kimi-code-gui:<sessionId>，
 * 届时必须递增版本号整批重导，并把 CLI 侧同会话的旧记录清掉，
 * 否则同一会话在历史里会出现两条。归属规则见 ./ownership.ts。
 */
const PARSER_VERSION = 6

const emptyStatus = (): ArchiveStatus => ({
  running: false,
  scanned: 0,
  imported: 0,
  skipped: 0,
  failed: 0,
  currentSource: null,
  lastImportAt: null,
  lastError: null,
  errors: []
})
let status = emptyStatus()

/** 正在进行的读取任务。关闭归档时要等它们收尾，避免清库之后又被写回来。 */
const activeTasks = new Set<Promise<unknown>>()

function track<T>(promise: Promise<T>): Promise<T> {
  activeTasks.add(promise)
  promise.then(
    () => activeTasks.delete(promise),
    () => activeTasks.delete(promise)
  )
  return promise
}

/** 状态里最多保留多少条文件级失败明细（超出丢最旧的） */
const MAX_FILE_ERRORS = 50

/**
 * 记录一次**文件级失败**。
 *
 * 文件级失败的含义：这个文件没读出来（太大 / 畸形 / 解压失败 / 解析器崩了），
 * 但**不影响整个导入任务**——其它 Agent、其它会话照常导入。
 * 与之相对的是「任务级失败」：扫描目录都打不开那种，整次导入作废（见 runArchiveImport 的外层 catch）。
 */
function recordFileError(error: {
  agentId: string
  parserId: string | null
  sourcePath: string
  kind: string
  message: string
  line: number | null
}): void {
  const entry: ArchiveFileError = {
    ...error,
    fileName: basename(error.sourcePath),
    at: Date.now()
  }
  status.errors.push(entry)
  if (status.errors.length > MAX_FILE_ERRORS) status.errors.shift()
  status.lastError = `${entry.agentId} · ${entry.fileName}：${entry.message}`
  log.warn('归档文件级失败', {
    agent: entry.agentId,
    parser: entry.parserId,
    file: entry.sourcePath,
    kind: entry.kind,
    line: entry.line,
    message: entry.message
  })
}

let watchers: FSWatcher[] = []
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pending = false
// 每轮授权有独立的取消信号。关闭后即使立刻重新开启，旧扫描也不能继续写库或恢复监听。
let service: AbortController | null = null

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

/** 原始载荷入库前的统一序列化（与各 SQLite 导入器共用同一份实现） */
const payloadToRaw = toRawPayload

async function importOne(
  source: {
    path: string
    agentId: string
    parserId: string
    kind: 'file' | 'sqlite-db'
  },
  force: boolean,
  signal: AbortSignal
): Promise<'imported' | 'skipped' | 'failed'> {
  if (source.kind === 'sqlite-db') return 'skipped'

  // Kimi 归属闸门：CLI 与桌面端共用同一份 wire.jsonl，同一段历史只能归一个条目。
  // 归属方不是当前读者就跳过 —— 同一会话进两份归档，历史上就会看到两条一样的对话。
  const kimi = evaluateKimiOwnership(
    source.path,
    source.agentId,
    kimiDesktopEntryCanTakeOver(AGENT_MANIFESTS)
  )
  if (kimi && !kimi.archive) {
    log.debug('Kimi 会话归属其它条目，已跳过', {
      path: source.path,
      owner: kimi.owner,
      reader: source.agentId
    })
    return 'skipped'
  }

  const info = await stat(source.path)
  signal.throwIfAborted()
  const previous = getArchivedSourceState(source.path)
  if (!force && previous && previous.mtime === info.mtimeMs && previous.bytes === info.size) {
    return 'skipped'
  }

  const parser = getParser(source.parserId)
  if (!parser) return 'skipped'

  // 文件级护栏：超大的文件连读都不读，避免把内存吃满
  if (info.size > DEFAULT_PARSE_LIMITS.maxFileBytes) {
    recordFileError({
      agentId: source.agentId,
      parserId: source.parserId,
      sourcePath: source.path,
      kind: 'too-large',
      message: `文件体积 ${info.size} 字节超过上限 ${DEFAULT_PARSE_LIMITS.maxFileBytes} 字节，已跳过`,
      line: null
    })
    return 'failed'
  }

  const buffer = await readFile(source.path, { signal })
  signal.throwIfAborted()
  const kind = sourceKindOf(source.path, buffer)
  if (kind === 'sqlite') return 'skipped'

  let text: string
  if (kind === 'jsonl-zstd') {
    try {
      text = decompressZstdFrames(buffer)
    } catch (error) {
      recordFileError({
        agentId: source.agentId,
        parserId: source.parserId,
        sourcePath: source.path,
        kind: 'zstd-decompress-failed',
        message: `zstd 解压失败：${String(error)}`,
        line: null
      })
      return 'failed'
    }
  } else {
    text = buffer.toString('utf8')
  }

  // 统一解析边界：单文件失败不致命，错误能定位到 Agent / 文件 / 行
  const outcome = parseFile(
    parser,
    { text, sourcePath: source.path, agentId: source.agentId },
    { bytes: buffer.byteLength }
  )
  for (const issue of outcome.issues) {
    log.debug('归档解析告警', {
      agent: source.agentId,
      file: source.path,
      kind: issue.kind,
      line: issue.line,
      message: issue.message
    })
  }
  if (!outcome.ok) {
    const failure = outcome.failure!
    // 空文件 / 不是这个 Agent 的格式：正常跳过，不算失败
    if (failure.kind === 'empty' || failure.kind === 'no-session') {
      log.debug('归档源文件无内容，已跳过', {
        agent: source.agentId,
        file: source.path,
        kind: failure.kind
      })
      return 'skipped'
    }
    recordFileError({
      agentId: source.agentId,
      parserId: source.parserId,
      sourcePath: source.path,
      kind: failure.kind,
      message: failure.message,
      line: failure.line
    })
    return 'failed'
  }

  const parsed = outcome.session!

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
  const signal = service?.signal
  if (!signal || !isArchiveReadAllowed()) return status
  if (status.running) {
    pending = true
    return status
  }
  const run = track(runImportLoop(agentId, signal))
  try {
    return await run
  } finally {
    if (activeTasks.has(run)) activeTasks.delete(run)
  }
}

async function runImportLoop(agentId: string | undefined, signal: AbortSignal): Promise<ArchiveStatus> {
  status = {
    ...status,
    running: true,
    scanned: 0,
    imported: 0,
    skipped: 0,
    failed: 0,
    currentSource: null,
    lastError: null,
    errors: []
  }
  emitProgress()
  const startedAt = Date.now()

  try {
    const force = getSetting('archive.parserVersion') !== String(PARSER_VERSION)
    const sources = await discoverArchiveSources(signal, agentId)
    signal.throwIfAborted()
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
            signal.throwIfAborted()
            const marker = `${info.mtimeMs}:${info.size}`
            const markerKey = sqliteMarkerKey(source.parserId)
            if (!force && getSetting(markerKey) === marker) {
              status.skipped += 1
            } else {
              const errorsBefore = status.errors.length
              const count = await importer(
                source.path,
                { mtime: info.mtimeMs, size: info.size },
                Date.now(),
                recordFileError
              )
              if (count > 0) {
                status.imported += count
                setSetting(markerKey, marker)
              } else if (status.errors.length > errorsBefore) {
                // 这个 Agent 的库读不出内容：文件级失败，别的 Agent 照常导入
                status.failed += 1
              } else {
                status.skipped += 1
                setSetting(markerKey, marker)
              }
            }
          }
        } else {
          const result = await importOne(source, force, signal)
          if (result === 'imported') status.imported += 1
          else if (result === 'failed') status.failed += 1
          else status.skipped += 1
        }
      } catch (error) {
        if (signal.aborted) return status
        // 兜底：走到这里说明是**文件级失败**——这个源处理不了，跳过它继续下一个
        status.failed += 1
        recordFileError({
          agentId: source.agentId,
          parserId: source.parserId,
          sourcePath: source.path,
          kind: 'import-failed',
          message: String(error),
          line: null
        })
      }
      if (status.scanned % 5 === 0) emitProgress()
      await sleepTick()
      signal.throwIfAborted()
    }

    // 源文件已被 Agent 删除 / 移走，或所属 Agent 条目已下线时，把归档条目一起清掉
    // （只在全量扫描时做）
    let removed = 0
    if (!agentId) {
      const knownAgents = new Set(AGENT_MANIFESTS.map((manifest) => manifest.id))
      for (const session of listArchivedSessions()) {
        // 已下线的 Agent 条目：旧版本归档里可能还留着它的会话记录。
        // 条目下线后同一段历史改由接管它的新条目导入（上面先导入、这里后清理），
        // 留着旧记录就是同一会话在历史里出现两份。
        if (!knownAgents.has(session.agentId)) {
          removeArchivedSession(session.id)
          removed += 1
          continue
        }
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
    if (signal.aborted) return status
    // 任务级失败：扫描本身出了问题（目录读不了、设置读写不了），整次导入作废。
    // 这是与「文件级失败」的分界——文件级失败只跳过一个文件，这里是整次任务失败。
    status.lastError = String(error)
    log.error('归档扫描失败', { error: String(error) })
  } finally {
    if (!signal.aborted) {
      status.running = false
      status.currentSource = null
      emitProgress()
      if (pending) {
        pending = false
        scheduleImport(signal, 500)
      }
    }
  }

  return status
}

function scheduleImport(signal: AbortSignal, delay = 1800): void {
  if (signal.aborted) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    if (!signal.aborted) void runArchiveImport()
  }, delay)
  debounceTimer.unref()
}

function setupWatchers(signal: AbortSignal): void {
  if (watchers.length > 0) return
  for (const root of archiveWatchRoots()) {
    if (!existsSync(root)) continue
    try {
      const watcher = watch(root, { recursive: true }, () => scheduleImport(signal))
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
  if (service || !isArchiveReadAllowed()) return
  service = new AbortController()
  const { signal } = service
  track(
    importWorkBuddyChanges(signal)
      .then((count) => {
        if (!signal.aborted && count > 0) notifyChangesChanged()
      })
      .catch((error) => {
        if (!signal.aborted) log.debug('WorkBuddy 改动导入失败', { error: String(error) })
      })
  )
  try {
    await runArchiveImport()
    if (!signal.aborted) setupWatchers(signal)
  } catch (error) {
    log.warn('归档服务启动失败', { error: String(error) })
  }
}

export function stopArchiveService(): void {
  service?.abort()
  service = null
  pending = false
  status = emptyStatus()
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = null
  for (const watcher of watchers) watcher.close()
  watchers = []
}

/**
 * 关闭归档后要清空已导入的数据。
 * 必须先等正在进行的读取收尾，否则它可能在清库之后又把数据写回来。
 */
export async function stopArchiveServiceAndWait(): Promise<void> {
  stopArchiveService()
  while (activeTasks.size > 0) {
    await Promise.allSettled([...activeTasks])
  }
}
