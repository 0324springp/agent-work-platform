import { BrowserWindow } from 'electron'
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  IPC,
  isProcessStartedBefore,
  planGuiLaunch,
  type AgentRuntime,
  type GuiLaunchPlan,
  type SessionRecord,
  type SessionsChangedEvent
} from '@awp/core'
import { bridge } from '../bridge/client'
import { getSession, updateSession } from '../db/repositories'
import { getAgent } from '../agents/detect'
import { createLogger } from '../logger'
import { recordSessionActivity } from '../activity'
import { startFileActivity, stopFileActivity } from '../file-activity'
import { refreshChangesForSession } from '../changes/service'
import { changeAutoRefresh } from '../changes/auto-refresh'
import { thumbnailManager } from './thumbnail'
import { embedManager } from './embed'
import { killProcessTree } from './process-kill'

const log = createLogger('window-session')
const POLL_INTERVAL = 2200
/** launcher 退出后等待真实窗口进程出现的宽限期（覆盖 Qoder 首次启动 ~10s） */
const REBIND_GRACE = 20000

interface WindowSessionEntry {
  sessionId: string
  pid: number
  hwnd: number | null
  windowTitle: string | null
  killedByUser: boolean
  /** false = 接管了用户已经打开的窗口，停止会话时不应杀进程 */
  owned: boolean
  /** 启动进程已退出、正在等待真实窗口进程出现的时间戳（launcher 转发场景） */
  rebindSince: number | null
  timer: ReturnType<typeof setInterval> | null
  startedAt: number
}

function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/**
 * 按 Agent 的真实 exe 查找已有窗口；若启动路径是版本管理 launcher
 * （例如 WorkBuddy.exe -> versions/5.13.2/WorkBuddy-app.exe），
 * 会继续匹配登记的 processNames 及安装目录 versions 子目录下的同名主程序。
 */
async function findWindowForAgent(
  matchExe: string,
  agent: AgentRuntime
): Promise<Record<string, unknown> | null> {
  const candidates = new Set<string>([matchExe])
  const baseNames = new Set<string>(
    (agent.window?.processNames ?? []).map((n) => (n.toLowerCase().endsWith('.exe') ? n : `${n}.exe`))
  )
  const dir = dirname(matchExe)
  const versionsDir = join(dir, 'versions')
  if (existsSync(versionsDir)) {
    try {
      for (const entry of readdirSync(versionsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const subDir = join(versionsDir, entry.name)
        for (const file of readdirSync(subDir, { withFileTypes: true })) {
          if (!file.isFile() || !file.name.toLowerCase().endsWith('.exe')) continue
          const stem = basename(file.name, '.exe').toLowerCase()
          const launcherStem = basename(matchExe, '.exe').toLowerCase()
          if (
            baseNames.has(file.name) ||
            Array.from(baseNames).some((b) => b.toLowerCase() === file.name.toLowerCase()) ||
            stem === `${launcherStem}-app`
          ) {
            candidates.add(join(subDir, file.name))
          }
        }
      }
    } catch {
      /* 忽略目录读取失败，退回基础 exe 匹配 */
    }
  }
  for (const name of baseNames) {
    candidates.add(name)
  }

  for (const candidate of candidates) {
    const found = await bridge.windowFindByExe(candidate)
    if (found?.found === true) return found
  }
  return null
}

class WindowSessionManager {
  private running = new Map<string, WindowSessionEntry>()
  /** 正在启动中的会话 Promise，防止并发点击触发双启动并覆盖真实 PID */
  private starting = new Map<string, Promise<void>>()

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId) || this.starting.has(sessionId)
  }

  runningIds(): string[] {
    return [...this.running.keys()]
  }

  async start(session: SessionRecord, agent: AgentRuntime): Promise<void> {
    if (this.running.has(session.id)) return
    const inflight = this.starting.get(session.id)
    if (inflight) return inflight
    const task = this.doStart(session, agent).finally(() => {
      if (this.starting.get(session.id) === task) this.starting.delete(session.id)
    })
    this.starting.set(session.id, task)
    return task
  }

  private async doStart(session: SessionRecord, agent: AgentRuntime): Promise<void> {
    if (this.running.has(session.id)) return
    // 包形态（Microsoft Store）条目：计划里给出真实 exe 与包激活兜底方式
    const plan = planGuiLaunch({
      resolvedPath: agent.resolvedPath,
      spawnArgs: agent.spawn.args,
      msix: agent.msixTarget
    })
    if (!plan) {
      throw new Error(`Agent「${agent.name}」没有可用的可执行文件路径`)
    }
    // 工作区目录不存在时，CreateProcessW 会失败且不给出可读原因
    if (!existsSync(session.cwd)) {
      throw new Error(`工作区目录不存在：${session.cwd}`)
    }

    // 先接管已经打开的窗口；单实例应用再次 launch 通常只是把旧窗口拉到前台
    // 兼容版本管理 launcher（如 WorkBuddy.exe -> versions/<ver>/WorkBuddy-app.exe）
    const existing = await findWindowForAgent(plan.matchExe, agent)
    const existingWindow = existing?.found === true
      ? (existing.window as
          | { pid?: number; hwnd?: number; title?: string; minimized?: boolean }
          | undefined)
      : undefined

    const startedAt = Date.now()
    let pid: number
    let hwnd: number | null = null
    let windowTitle: string | null = null
    let owned = false

    if (existingWindow?.pid && existingWindow.hwnd) {
      pid = existingWindow.pid
      hwnd = existingWindow.hwnd
      windowTitle = existingWindow.title ?? null
      owned = false
      if (existingWindow.minimized) {
        // 最小化窗口的 DWM 缩略图是黑屏，先恢复
        await bridge.windowFocus(hwnd)
        await new Promise((resolve) => setTimeout(resolve, 350))
      }
      log.info('接管已运行的 GUI 窗口', {
        sessionId: session.id,
        agent: agent.id,
        pid,
        hwnd,
        exe: plan.matchExe
      })
      recordSessionActivity(
        session,
        'window',
        '接管已运行窗口',
        `${windowTitle ?? '未命名窗口'} · pid ${pid}`
      )
    } else {
      const launched = await this.launch(plan, session, agent)
      pid = launched.pid
      owned = true
      recordSessionActivity(
        session,
        'window',
        launched.via === 'package' ? '已发起包激活' : 'GUI 应用已启动',
        launched.via === 'package'
          ? `pid ${pid} · 包激活 ${plan.fallback?.args[0] ?? ''}（等待真实窗口）`
          : `pid ${pid} · ${plan.primary.exe}`
      )
    }
    startFileActivity(session)
    changeAutoRefresh.attach(session.id)

    updateSession(session.id, {
      status: 'running',
      startedAt,
      endedAt: null,
      settledAt: null,
      exitCode: null,
      lastActiveAt: startedAt,
      pid,
      hwnd,
      windowTitle
    })

    const entry: WindowSessionEntry = {
      sessionId: session.id,
      pid,
      hwnd,
      windowTitle,
      killedByUser: false,
      owned,
      rebindSince: null,
      startedAt,
      timer: null
    }
    this.running.set(session.id, entry)
    entry.timer = setInterval(() => void this.poll(entry), POLL_INTERVAL)
    this.broadcast({ sessionId: session.id, workspaceId: session.workspaceId ?? undefined })
    void this.poll(entry)
  }

  /**
   * 启动 GUI 应用。
   *
   * 包形态（Microsoft Store / MSIX）首选包目录里的真实 exe：这样 pid 就是
   * 真实进程，窗口句柄与标题都能直接拿到。真实 exe 起不来时回退包激活
   * （shell:AppsFolder\<AUMID>）：启动器会秒退，随后按真实 exe 重绑定窗口。
   */
  private async launch(
    plan: GuiLaunchPlan,
    session: SessionRecord,
    agent: AgentRuntime
  ): Promise<{ pid: number; via: 'exe' | 'package' }> {
    try {
      const launched = await bridge.procLaunch({
        exe: plan.primary.exe,
        args: plan.primary.args,
        cwd: session.cwd,
        env: agent.spawn.env
      })
      if (!launched) {
        throw new Error('agent-bridge 不可用，无法启动 GUI Agent')
      }
      log.info('启动 GUI 会话', {
        sessionId: session.id,
        agent: agent.id,
        pid: launched.pid,
        exe: plan.primary.exe,
        via: 'exe'
      })
      return { pid: launched.pid, via: 'exe' }
    } catch (error) {
      if (!plan.fallback) throw error
      log.warn('真实 exe 启动失败，改用包激活', {
        sessionId: session.id,
        agent: agent.id,
        error: String(error)
      })
      const launched = await bridge.procLaunch({
        exe: plan.fallback.exe,
        args: plan.fallback.args,
        cwd: session.cwd,
        env: agent.spawn.env
      })
      if (!launched) throw error
      log.info('已发起包激活', {
        sessionId: session.id,
        agent: agent.id,
        pid: launched.pid,
        activation: plan.fallback.args[0]
      })
      return { pid: launched.pid, via: 'package' }
    }
  }

  /**
   * 应用重启后接管仍在运行的 GUI 会话。
   * 进程存活即接管；窗口句柄失效时按 pid 重新查找。接管会话不杀用户进程。
   */
  async adopt(session: SessionRecord): Promise<boolean> {
    if (this.running.has(session.id)) return true
    if (session.mode !== 'window' || !session.pid) return false
    const state = await bridge.procState(session.pid)
    if (!state || state.alive === false) return false

    let hwnd: number | null = null
    if (session.hwnd && (await bridge.windowExists(session.hwnd)) !== false) {
      hwnd = session.hwnd
    }
    let windowTitle = session.windowTitle
    if (!hwnd) {
      const found = await bridge.windowFind(session.pid)
      const window = found?.window as { hwnd?: number; title?: string } | undefined
      if (!window || typeof window.hwnd !== 'number') return false
      hwnd = window.hwnd
      windowTitle = window.title ?? null
    }

    const startedAt = session.startedAt ?? Date.now()
    updateSession(session.id, {
      status: 'running',
      startedAt,
      endedAt: null,
      settledAt: null,
      exitCode: null,
      lastActiveAt: Date.now(),
      hwnd,
      windowTitle
    })

    const entry: WindowSessionEntry = {
      sessionId: session.id,
      pid: session.pid,
      hwnd,
      windowTitle,
      killedByUser: false,
      owned: false,
      rebindSince: null,
      startedAt,
      timer: null
    }
    this.running.set(session.id, entry)
    entry.timer = setInterval(() => void this.poll(entry), POLL_INTERVAL)
    this.broadcast({ sessionId: session.id, workspaceId: session.workspaceId ?? undefined })
    void this.poll(entry)
    recordSessionActivity(
      session,
      'window',
      '重新接管运行中的窗口',
      `${windowTitle ?? '未命名窗口'} · pid ${session.pid}`
    )
    log.info('重新接管 GUI 会话', {
      sessionId: session.id,
      pid: session.pid,
      hwnd
    })
    return true
  }

  async stop(sessionId: string, force = false): Promise<void> {
    const entry = this.running.get(sessionId)
    if (!entry) return
    entry.killedByUser = true
    log.info('停止 GUI 会话', { sessionId, pid: entry.pid, owned: entry.owned, force })

    if (!entry.owned && !force) {
      this.finish(sessionId, { status: 'killed', exitCode: null })
      return
    }

    // 接管的进程不在 Job Object 里，先让 taskkill 把子进程一起带走
    await killProcessTree(entry.pid)

    const killed = await bridge.killTree(entry.pid)
    if (!killed) {
      this.finish(sessionId, { status: 'killed', exitCode: null })
      return
    }
    // bridge 已发出终止；若 3 秒内轮询仍没看到进程退出，强制收尾。
    // 注意只处理「同一次」会话条目：停止后可能立刻又重新启动（重启应用），
    // 新条目不能被旧定时器收掉。
    setTimeout(() => {
      if (this.running.get(sessionId) === entry) {
        this.finish(sessionId, { status: 'killed', exitCode: null })
      }
    }, 3000)
  }

  async focus(sessionId: string): Promise<boolean> {
    const entry = this.running.get(sessionId)
    if (!entry) return false

    if (!entry.hwnd) {
      await this.refreshWindow(entry)
    }
    if (!entry.hwnd) return false
    const focused = await bridge.windowFocus(entry.hwnd)
    log.info('聚焦 GUI 窗口', { sessionId, hwnd: entry.hwnd, focused })
    return focused
  }

  killAll(): void {
    for (const entry of this.running.values()) {
      entry.killedByUser = true
      // 接管来的用户应用不杀，只清掉会话监护
      if (entry.owned) void bridge.killTree(entry.pid)
      if (entry.timer) clearInterval(entry.timer)
    }
    this.running.clear()
  }

  private async poll(entry: WindowSessionEntry): Promise<void> {
    // 条目已被停止 / 替换（重启应用会立刻建新条目），旧定时器自行退出
    if (this.running.get(entry.sessionId) !== entry) {
      if (entry.timer) clearInterval(entry.timer)
      return
    }

    try {
      const state = await bridge.procState(entry.pid)
      if (state && state.alive === false) {
        // launcher 把启动转发给了已经运行的实例后会自己退出（Qoder 的版本管理
        // launcher 就是如此）。此时窗口仍在新进程里：先给一段宽限期，等窗口出现后
        // 改跟踪真实窗口进程，不要直接结束会话。
        if (await this.rebindToWindow(entry)) return
        if (entry.owned) {
          entry.rebindSince ??= Date.now()
          if (Date.now() - entry.rebindSince < REBIND_GRACE) return
        }
        this.finish(entry.sessionId, {
          status: entry.killedByUser ? 'killed' : 'done',
          exitCode: typeof state.exitCode === 'number' ? state.exitCode : null
        })
        return
      }
      await this.refreshWindow(entry)
    } catch (error) {
      log.debug('GUI 会话轮询失败', { sessionId: entry.sessionId, error: String(error) })
    }
  }

  /**
   * 启动进程已退出但窗口还在时，改跟踪真实窗口进程。
   * 只认与 Agent 可执行文件同名的窗口，避免绑到无关应用。
   * 匹配依据是 exe 路径（不是 processNames / titlePatterns）：包形态条目这里
   * 拿到的是包目录里的真实 exe，bridge 按完整路径与文件名两级匹配。
   */
  private async rebindToWindow(entry: WindowSessionEntry): Promise<boolean> {
    const session = getSession(entry.sessionId)
    if (!session) return false
    const agent = getAgent(session.agentId)
    if (!agent || !agent.resolvedPath) return false
    const plan = planGuiLaunch({
      resolvedPath: agent.resolvedPath,
      spawnArgs: agent.spawn.args,
      msix: agent.msixTarget
    })
    const matchExe = plan?.matchExe ?? agent.resolvedPath
    const found = await findWindowForAgent(matchExe, agent)
    if (!found || found.found !== true) return false
    const window = found.window as
      | { pid?: number; hwnd?: number; title?: string }
      | undefined
    if (!window || typeof window.pid !== 'number' || typeof window.hwnd !== 'number') return false
    if (window.pid === entry.pid) return false
    const state = await bridge.procState(window.pid)
    if (!state || state.alive === false) return false

    // 窗口进程早于本次启动 → 这是用户自己开着的实例。我们只是接管它，
    // 不拥有它：停止会话时不能把用户进程杀掉。
    const createdAt = typeof state.createdAt === 'number' ? state.createdAt : null
    if (isProcessStartedBefore(createdAt, entry.startedAt)) {
      entry.owned = false
      log.info('重绑定到用户已运行的实例，本会话不拥有该进程', {
        sessionId: entry.sessionId,
        pid: window.pid,
        createdAt,
        startedAt: entry.startedAt
      })
    }

    entry.pid = window.pid
    entry.hwnd = window.hwnd
    entry.windowTitle = window.title ?? null
    updateSession(entry.sessionId, {
      status: 'running',
      pid: entry.pid,
      hwnd: entry.hwnd,
      windowTitle: entry.windowTitle,
      endedAt: null,
      exitCode: null,
      lastActiveAt: Date.now()
    })
    log.info('启动被 launcher 转发，改跟踪真实窗口进程', {
      sessionId: entry.sessionId,
      pid: entry.pid,
      hwnd: entry.hwnd
    })
    recordSessionActivity(
      session,
      'window',
      '已接管真实窗口进程',
      `${entry.windowTitle ?? '未命名窗口'} · pid ${entry.pid}`
    )
    this.broadcast({ sessionId: entry.sessionId })
    return true
  }

  private async refreshWindow(entry: WindowSessionEntry): Promise<void> {
    // 嵌入后目标窗口已经变成 Electron 的子窗口，不再是顶层窗口；
    // 继续轮询会误选 Qoder 的其它顶层窗口，导致反复 detach / embed。
    if (embedManager.isEmbedded(entry.sessionId)) return
    const found = await bridge.windowFind(entry.pid)
    if (!found || found.found !== true) return
    const window = found.window as
      | { hwnd?: number; title?: string; minimized?: boolean }
      | undefined
    if (!window || typeof window.hwnd !== 'number') return

    const changed = entry.hwnd !== window.hwnd || entry.windowTitle !== (window.title ?? '')
    entry.hwnd = window.hwnd
    entry.windowTitle = window.title ?? null
    if (!changed) return

    updateSession(entry.sessionId, {
      hwnd: entry.hwnd,
      windowTitle: entry.windowTitle,
      lastActiveAt: Date.now()
    })
    const session = getSession(entry.sessionId)
    if (session) {
      recordSessionActivity(
        session,
        'window',
        '窗口已更新',
        `${entry.windowTitle ?? '未命名'} · 0x${entry.hwnd.toString(16)}`
      )
    }
    this.broadcast({ sessionId: entry.sessionId })
  }

  private finish(
    sessionId: string,
    patch: { status: SessionRecord['status']; exitCode: number | null }
  ): void {
    const entry = this.running.get(sessionId)
    if (!entry) return
    if (entry.timer) clearInterval(entry.timer)
    this.running.delete(sessionId)
    void thumbnailManager.unbind(sessionId)
    void embedManager.detach(sessionId)
    stopFileActivity(sessionId)
    changeAutoRefresh.detach(sessionId)

    const endedAt = Date.now()
    updateSession(sessionId, {
      status: patch.status,
      endedAt,
      exitCode: patch.exitCode,
      hwnd: null,
      lastActiveAt: endedAt
    })
    const session = getSession(sessionId)
    if (session) {
      recordSessionActivity(
        session,
        patch.status === 'done' ? 'process' : 'error',
        patch.status === 'done' ? 'GUI 应用已退出' : 'GUI 会话已结束',
        `状态 ${patch.status} · 退出码 ${patch.exitCode ?? '—'}`
      )
      void refreshChangesForSession(session)
    }
    log.info('GUI 会话结束', { sessionId, pid: entry.pid, status: patch.status })
    this.broadcast({ sessionId })
    setTimeout(() => {
      updateSession(sessionId, { settledAt: Date.now() })
      this.broadcast({ sessionId })
    }, 400)
  }

  private broadcast(payload: SessionsChangedEvent): void {
    broadcast(IPC.evtSessionsChanged, payload)
  }
}

export const windowSessionManager = new WindowSessionManager()
