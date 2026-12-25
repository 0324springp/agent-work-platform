import { BrowserWindow } from 'electron'
import * as pty from 'node-pty'
import type { IPty } from 'node-pty'
import {
  closeSync,
  createWriteStream,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
  type WriteStream
} from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import {
  IPC,
  type AgentRuntime,
  type SessionRecord,
  type SessionScrollback,
  type SessionsChangedEvent
} from '@awp/core'
import { createLogger } from '../logger'
import { getMetaPath, getScrollbackPath, getTranscriptPath } from '../env'
import { getSession, updateSession } from '../db/repositories'
import { isDarkAppearance } from '../preferences'
import { refreshChangesForSession } from '../changes/service'
import { bridge } from '../bridge/client'
import { recordSessionActivity } from '../activity'
import { startFileActivity, stopFileActivity } from '../file-activity'
import { waitingService } from '../waiting'
import { changeAutoRefresh } from '../changes/auto-refresh'

const log = createLogger('pty')

/** 回放时最多读取的字节数，避免超大日志拖死渲染 */
const MAX_REPLAY_BYTES = 4 * 1024 * 1024

interface RunningSession {
  sessionId: string
  proc: IPty
  stream: WriteStream
  killedByUser: boolean
}

/**
 * 把主题模式合并进 opencode 的配置内容（仅影响本应用拉起的会话）。
 * opencode 的「system」主题依赖终端上报背景色，但 xterm.js/ConPTY 下拿不到，
 * 因此浅色外观时直接显式指定 light，避免 TUI 里出现深色输入框、深色标题栏。
 * 用户已有的 OPENCODE_CONFIG_CONTENT 无法解析时保持原样，避免破坏其配置。
 */
function withOpencodeTheme(current: string | undefined): string | undefined {
  let base: Record<string, unknown> = {}
  if (current && current.trim()) {
    try {
      const parsed: unknown = JSON.parse(current)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
      base = parsed as Record<string, unknown>
    } catch {
      return undefined
    }
  }
  const existingTheme =
    typeof base.theme === 'object' && base.theme !== null && !Array.isArray(base.theme)
      ? (base.theme as Record<string, unknown>)
      : {}
  base.theme = { name: 'opencode', ...existingTheme, mode: 'light' }
  return JSON.stringify(base)
}

/**
 * 构造在 Windows 上可用的启动目标。
 * .cmd / .bat 必须经 cmd.exe，.ps1 经 powershell，其余直接执行。
 */
export function buildPtyCommand(exePath: string, args: string[]): { file: string; args: string[] } {
  const lower = exePath.toLowerCase()
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', exePath, ...args] }
  }
  if (lower.endsWith('.ps1')) {
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', exePath, ...args]
    }
  }
  return { file: exePath, args }
}

export function readScrollback(sessionId: string): SessionScrollback {
  let cols: number | null = null
  let rows: number | null = null
  try {
    const meta = JSON.parse(readFileSync(getMetaPath(sessionId), 'utf8')) as {
      cols?: number
      rows?: number
    }
    cols = typeof meta.cols === 'number' ? meta.cols : null
    rows = typeof meta.rows === 'number' ? meta.rows : null
  } catch {
    /* 没有几何信息 */
  }

  let transcript: string | null = null
  try {
    transcript = readFileSync(getTranscriptPath(sessionId), 'utf8')
  } catch {
    /* 没有纯文本快照 */
  }

  return { raw: readRawScrollback(sessionId), cols, rows, transcript }
}

function readRawScrollback(sessionId: string): string {
  const file = getScrollbackPath(sessionId)
  if (!existsSync(file)) return ''
  try {
    const size = statSync(file).size
    const start = Math.max(0, size - MAX_REPLAY_BYTES)
    const length = size - start
    const fd = openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, start)
      return buffer.toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    log.warn('读取回放失败', { sessionId, error: String(error) })
    return ''
  }
}

/** 记录原始流写入时的终端几何，供回放时判断能否安全重放 */
export function writePtyMeta(sessionId: string, cols: number, rows: number): void {
  try {
    writeFileSync(getMetaPath(sessionId), JSON.stringify({ cols, rows }))
  } catch (error) {
    log.debug('写入 replay meta 失败', { sessionId, error: String(error) })
  }
}

/**
 * 在强杀前记录整棵进程树。taskkill /T 本身会处理子进程，但已被重新挂接到
 * 其他父进程的孙进程会漏掉；这份快照用于二轮补杀（Job Object 的临时替代）。
 */
function snapshotDescendants(rootPid: number): Promise<number[]> {
  const script =
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress'
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 4000, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve([])
          return
        }
        try {
          const raw = JSON.parse(stdout) as
            | { ProcessId: number; ParentProcessId: number }
            | Array<{ ProcessId: number; ParentProcessId: number }>
          const rows = Array.isArray(raw) ? raw : [raw]
          const children = new Map<number, number[]>()
          for (const row of rows) {
            const parent = Number(row.ParentProcessId)
            const child = Number(row.ProcessId)
            if (!Number.isFinite(parent) || !Number.isFinite(child)) continue
            const list = children.get(parent) ?? []
            list.push(child)
            children.set(parent, list)
          }
          const result: number[] = []
          const queue = [Number(rootPid)]
          const seen = new Set<number>(queue)
          while (queue.length > 0) {
            const current = queue.shift() as number
            for (const child of children.get(current) ?? []) {
              if (seen.has(child)) continue
              seen.add(child)
              result.push(child)
              queue.push(child)
            }
          }
          resolve(result)
        } catch {
          resolve([])
        }
      }
    )
  })
}

class PtyManager {
  private running = new Map<string, RunningSession>()
  private metaTimers = new Map<string, ReturnType<typeof setTimeout>>()

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId)
  }

  runningIds(): string[] {
    return [...this.running.keys()]
  }

  /** 返回 true 表示本次真正拉起了新进程（用于保证 initialInput 只派发一次） */
  start(
    session: SessionRecord,
    agent: AgentRuntime,
    cols: number,
    rows: number,
    initialInput?: string
  ): boolean {
    if (this.running.has(session.id)) {
      log.debug('会话已在运行，忽略重复启动', { sessionId: session.id })
      return false
    }
    if (!agent.resolvedPath) {
      throw new Error(`Agent「${agent.name}」没有可用的可执行文件路径`)
    }
    // 工作区目录不存在时立刻报错：否则 node-pty 只会安静地失败，
    // 用户看到的是「拉不起来」却没有任何原因
    if (!existsSync(session.cwd)) {
      throw new Error(`工作区目录不存在：${session.cwd}`)
    }

    const command = buildPtyCommand(agent.resolvedPath, agent.spawn.args)
    // 告诉 TUI 当前终端的深浅色（格式「前景;背景」，与 xterm/rxvt 一致），
    // 部分基于 termenv 的 CLI 会据此选择浅色/深色主题。
    const dark = isDarkAppearance()
    const colorFgBg = dark ? '15;0' : '0;15'
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      ...agent.spawn.env,
      COLORFGBG: colorFgBg
    }
    if (session.agentId === 'opencode' && !dark) {
      const content = withOpencodeTheme(env.OPENCODE_CONFIG_CONTENT)
      if (content) env.OPENCODE_CONFIG_CONTENT = content
    }
    const scrollPath = getScrollbackPath(session.id)
    const stream = createWriteStream(scrollPath, { flags: 'a' })
    stream.write(`\r\n\x1b[90m── ${new Date().toLocaleString()} · ${agent.name} ──\x1b[0m\r\n`)

    const proc = pty.spawn(command.file, command.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: session.cwd,
      env,
      useConpty: true
    })

    const entry: RunningSession = {
      sessionId: session.id,
      proc,
      stream,
      killedByUser: false
    }
    this.running.set(session.id, entry)
    writePtyMeta(session.id, cols, rows)

    // M3：把 node-pty 拉起的进程挂到 bridge 的 Job Object，进程树不再依赖 PID 快照
    void bridge.attachJob(proc.pid).then((attached) => {
      log.info(attached ? '进程已挂载 Job Object' : 'Job Object 不可用，保留 taskkill 兜底', {
        sessionId: session.id,
        pid: proc.pid
      })
    })

    updateSession(session.id, {
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      settledAt: null,
      exitCode: null,
      lastActiveAt: Date.now()
    })

    if (initialInput) {
      // TUI 需要一点时间初始化，过早写入会被吞掉
      setTimeout(() => {
        if (!this.running.has(session.id)) return
        const payload = /[\r\n]$/.test(initialInput) ? initialInput : `${initialInput}\r`
        this.write(session.id, payload)
        log.info('派发首条输入', { sessionId: session.id, length: payload.length })
      }, 1500)
    }
    log.info('启动会话', { sessionId: session.id, agent: agent.id, pid: proc.pid, cwd: session.cwd })
    recordSessionActivity(session, 'process', 'CLI 进程已启动', `pid ${proc.pid} · ${session.cwd}`)
    startFileActivity(session)
    waitingService.attach(session.id)
    // 运行中持续刷新改动，长任务跑到一半也能看到改了什么
    changeAutoRefresh.attach(session.id)

    proc.onData((data) => {
      stream.write(data)
      waitingService.push(session.id, data)
      this.broadcast(IPC.evtPtyData, { sessionId: session.id, data })
    })

    proc.onExit(({ exitCode }) => {
      const killed = entry.killedByUser
      this.running.delete(session.id)
      stream.end()
      const endedAt = Date.now()
      updateSession(session.id, {
        status: killed ? 'killed' : exitCode === 0 ? 'done' : 'error',
        endedAt,
        exitCode,
        lastActiveAt: endedAt
      })
      this.broadcast(IPC.evtPtyExit, { sessionId: session.id, exitCode })
      this.broadcastSessionsChanged({
        sessionId: session.id,
        workspaceId: session.workspaceId ?? undefined
      })
      stopFileActivity(session.id)
      recordSessionActivity(
        session,
        killed || exitCode !== 0 ? 'error' : 'process',
        killed ? '会话被停止' : 'CLI 进程已退出',
        `退出码 ${exitCode}`
      )
      log.info('会话退出', { sessionId: session.id, exitCode, killed })

      // 关闭 Job Object，顺带清掉 Agent 退出后残留的孙进程
      waitingService.detach(session.id)
      waitingService.notifySessionFinished(session, !killed && exitCode === 0)
      changeAutoRefresh.detach(session.id)

      void bridge.killTree(proc.pid).catch(() => undefined)

      // 进程退出 ≠ 收尾完成：后续的 diff / 归档等副作用在这里独立收尾
      const latest = getSession(session.id) ?? session
      void refreshChangesForSession(latest)
      this.settle(session.id, endedAt)
    })

    return true
  }

  /** 独立于进程退出执行副作用收尾；失败不应影响会话状态 */
  private settle(sessionId: string, endedAt: number): void {
    setTimeout(() => {
      const settleAt = Date.now()
      updateSession(sessionId, { settledAt: settleAt })
      this.broadcastSessionsChanged({ sessionId })
      log.debug('会话收尾完成', { sessionId, waitedMs: settleAt - endedAt })
    }, 400)
  }

  write(sessionId: string, data: string): void {
    this.running.get(sessionId)?.proc.write(data)
    // 用户已经回应了，Agent 应该不会还停在授权确认上
    waitingService.notifyUserInput(sessionId)
  }

  resize(sessionId: string, cols: number, rows: number): void {
    try {
      this.running.get(sessionId)?.proc.resize(cols, rows)
    } catch (error) {
      log.debug('resize 失败', { sessionId, error: String(error) })
    }
    const existing = this.metaTimers.get(sessionId)
    if (existing) clearTimeout(existing)
    this.metaTimers.set(
      sessionId,
      setTimeout(() => {
        this.metaTimers.delete(sessionId)
        writePtyMeta(sessionId, cols, rows)
      }, 400)
    )
  }

  /** Windows 下必须强杀整棵进程树，否则会残留 npm/node 子进程 */
  stop(sessionId: string): void {
    const entry = this.running.get(sessionId)
    if (!entry) return
    entry.killedByUser = true
    const pid = entry.proc.pid
    log.info('停止会话', { sessionId, pid })

    const killTree = (target: number): void => {
      try {
        spawn('taskkill', ['/PID', String(target), '/T', '/F'], { windowsHide: true })
      } catch (error) {
        log.warn('taskkill 失败，回退到 pty.kill', { error: String(error) })
      }
    }

    let fallbackStarted = false
    const fallback = (): void => {
      if (fallbackStarted) return
      fallbackStarted = true

      // 快照不应拖慢停止操作：最多等 800ms，超时就先杀根进程
      let killed = false
      const killOnce = (): void => {
        if (killed) return
        killed = true
        killTree(pid)
      }
      const killTimer = setTimeout(killOnce, 800)
      void snapshotDescendants(pid).then((descendants) => {
        clearTimeout(killTimer)
        killOnce()
        // 二轮补杀：覆盖 taskkill 执行期间被重新挂接、已经脱离原树的孙进程
        if (descendants.length > 0) {
          setTimeout(() => {
            for (const child of descendants) {
              if (child === pid) continue
              spawn('taskkill', ['/PID', String(child), '/F'], { windowsHide: true })
            }
          }, 700)
        }
      })
    }

    // 优先交给 Job Object；bridge 不可用时 900ms 后回退到 taskkill + 快照
    void bridge
      .killTree(pid)
      .then((handled) => {
        if (!handled) fallback()
      })
      .catch(() => fallback())
    setTimeout(() => {
      if (!fallbackStarted) fallback()
    }, 900)

    setTimeout(() => {
      if (this.running.has(sessionId)) {
        try {
          entry.proc.kill()
        } catch {
          /* 已退出 */
        }
      }
    }, 3000)
  }

  killAll(): void {
    for (const sessionId of this.running.keys()) this.stop(sessionId)
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload)
    }
  }

  private broadcastSessionsChanged(payload?: SessionsChangedEvent): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.evtSessionsChanged, payload ?? {})
    }
  }
}

export const ptyManager = new PtyManager()
