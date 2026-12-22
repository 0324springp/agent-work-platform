import { app, BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { join, resolve } from 'node:path'
import {
  BRIDGE_MINOR_OVERLAY_DEMOTE,
  BRIDGE_PROTOCOL,
  evaluateBridgeHello,
  IPC,
  type BridgeProtocolVersion,
  type BridgeStatus,
  type BridgeStatusEvent
} from '@awp/core'
import { createLogger } from '../logger'

const log = createLogger('bridge')
// 支持测试实例使用独立管道，避免两个 Electron 实例抢同一个 bridge
const PIPE = process.env.AWP_BRIDGE_PIPE || '\\\\.\\pipe\\awp-agent-bridge'
const CALL_TIMEOUT = 8000
// 断线后单次退避最多 2s，首次拉起进程时再给命名管道少量就绪时间。
export const RECONNECT_BACKOFF_MS = [300, 600, 1200, 2000] as const
const PIPE_READY_DELAYS_MS = [100, 200, 400] as const
const CONNECT_TIMEOUT_MS = 300
const HELLO_TIMEOUT_MS = 1500

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** bridge 返回的窗口原始状态，Electron 侧持久化以便崩溃后还原 */
export interface EmbedStateInfo {
  originalParent: number
  style: number
  exstyle: number
  rect: { left: number; top: number; right: number; bottom: number }
}

/** 浮层嵌入保存的原始 owner / style / 尺寸 */
export interface OverlayStateInfo {
  originalOwner: number
  style: number
  exstyle: number
  rect: { left: number; top: number; right: number; bottom: number }
}

interface ClientDeps {
  connect: (pipe: string) => net.Socket
  /** 省略时只管理管道。测试可以注入独立的进程、命名管道或内存 socket。 */
  spawn?: () => ChildProcess | null
}

const productionDeps: ClientDeps = {
  connect: (pipe) => net.connect(pipe),
  spawn: () => {
    const exe = bridgePath()
    if (!exe) return null
    return spawn(exe, ['--pipe', PIPE, '--parent', String(process.pid)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  }
}

function bridgePath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'agent-bridge.exe')]
    : [
        resolve(app.getAppPath(), '..', '..', 'native', 'agent-bridge', 'target', 'release', 'agent-bridge.exe'),
        resolve(app.getAppPath(), '..', '..', 'native', 'agent-bridge', 'target', 'debug', 'agent-bridge.exe')
      ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

export class BridgeClient {
  private child: ChildProcess | null = null
  private socket: net.Socket | null = null
  private disconnect: ((reason: string) => void) | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private starting: Promise<boolean> | null = null
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private unavailableUntil = 0
  private fatalReason: string | null = null
  private shuttingDown = false
  private negotiated: BridgeProtocolVersion | null = null
  private statusEvent: BridgeStatusEvent | null = null
  private readonly deps: ClientDeps
  onStatusChange: ((status: BridgeStatus) => void) | null = null

  constructor(deps: ClientDeps = productionDeps) {
    this.deps = deps
  }

  getStatus(): BridgeStatus {
    return this.statusEvent?.status ?? 'connecting'
  }

  /** 首次按需启动前为 null，供后挂载的渲染层获取快照。 */
  getStatusEvent(): BridgeStatusEvent | null {
    return this.statusEvent
  }

  getReconnectAttempt(): number {
    return this.reconnectAttempt
  }

  getNegotiatedProtocol(): BridgeProtocolVersion | null {
    return this.negotiated
  }

  getFatalReason(): string | null {
    return this.fatalReason
  }

  private broadcastStatus(status: BridgeStatus, message: string): void {
    const attempt = status === 'reconnecting' ? this.reconnectAttempt : null
    const event = { status, attempt, message }
    this.statusEvent = event
    this.onStatusChange?.(status)
    broadcastBridgeStatus(event)
  }

  isAvailable(): boolean {
    return this.negotiated !== null && this.socket !== null && !this.socket.destroyed
  }

  isUnavailable(): boolean {
    return this.shuttingDown || this.fatalReason !== null || Date.now() < this.unavailableUntil
  }

  resetUnavailable(): void {
    this.unavailableUntil = 0
    this.fatalReason = null
  }

  private markUnavailable(reason: string, fatal = false): void {
    this.reconnectAttempt = 0
    if (fatal) this.fatalReason = reason
    else this.unavailableUntil = Date.now() + 30_000 // 仅首次找不到桥时按需冷却
    log.warn('桥接不可用', { reason })
    this.broadcastStatus('unavailable', '桥接不可用：' + reason)
  }

  /** 心跳探测；bridge 不可用时返回 null，而不是抛未处理的拒绝 */
  async ping(): Promise<{ version: string; pid: number } | null> {
    if (!(await this.ensureStarted())) return null
    try {
      return await this.call<{ version: string; pid: number }>('ping')
    } catch {
      return null
    }
  }

  async procLaunch(params: {
    exe: string
    args: string[]
    cwd?: string
    env?: Record<string, string>
  }): Promise<{ pid: number } | null> {
    if (!(await this.ensureStarted())) return null
    return this.call<{ pid: number }>('proc.launch', params)
  }

  async attachJob(pid: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      await this.call('job.attach', { pid })
      return true
    } catch (error) {
      log.warn('Job Object 挂载失败，回退 taskkill', { pid, error: String(error) })
      return false
    }
  }

  async killTree(pid: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      await this.call('proc.killTree', { pid })
      return true
    } catch (error) {
      log.debug('bridge killTree 失败', { pid, error: String(error) })
      return false
    }
  }

  async releaseJob(pid: number): Promise<void> {
    if (!(await this.ensureStarted())) return
    try {
      await this.call('proc.release', { pid })
    } catch {
      /* bridge 可能已退出 */
    }
  }

  async procState(pid: number): Promise<Record<string, unknown> | null> {
    if (!(await this.ensureStarted())) return null
    return this.call<Record<string, unknown>>('proc.state', { pid })
  }

  async windowFind(pid: number): Promise<Record<string, unknown> | null> {
    if (!(await this.ensureStarted())) return null
    return this.call<Record<string, unknown>>('window.find', { pid })
  }

  async windowFindByExe(exe: string): Promise<Record<string, unknown> | null> {
    if (!(await this.ensureStarted())) return null
    return this.call<Record<string, unknown>>('window.findByExe', { exe })
  }

  async windowClientSize(hwnd: number): Promise<{ width: number; height: number } | null> {
    if (!(await this.ensureStarted())) return null
    return this.call<{ width: number; height: number }>('window.clientSize', { hwnd })
  }

  async embedWindow(params: {
    parentHwnd: number
    targetHwnd: number
    x: number
    y: number
    width: number
    height: number
  }): Promise<EmbedStateInfo | null> {
    if (!(await this.ensureStarted())) return null
    const result = await this.call<{ ok: boolean; state?: EmbedStateInfo }>('window.embed', params)
    return result?.ok === true ? (result.state ?? null) : null
  }

  async embedSetBounds(params: {
    targetHwnd: number
    x: number
    y: number
    width: number
    height: number
  }): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    const result = await this.call<{ ok: boolean }>('window.embedSetBounds', params)
    return result?.ok === true
  }

  async embedSetVisible(targetHwnd: number, visible: boolean): Promise<void> {
    if (!(await this.ensureStarted())) return
    try {
      await this.call('window.embedSetVisible', { targetHwnd, visible })
    } catch {
      /* ignore */
    }
  }

  async detachWindow(targetHwnd: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.detach', { targetHwnd })
      return result?.ok === true
    } catch {
      return false
    }
  }

  /** 用 Electron 保存的原始状态还原；bridge 重启后仍可执行 */
  async restoreEmbed(state: {
    targetHwnd: number
    originalParent: number
    style: number
    exstyle: number
    left: number
    top: number
    right: number
    bottom: number
  }): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.restoreEmbed', state)
      return result?.ok === true
    } catch {
      return false
    }
  }

  /** 目标窗口是否仍存在（窗口重建 / 进程退出检测） */
  async windowExists(hwnd: number): Promise<boolean | null> {
    if (!(await this.ensureStarted())) return null
    try {
      const result = await this.call<{ exists: boolean }>('window.exists', { hwnd })
      return result?.exists === true
    } catch {
      return null
    }
  }

  /** 目标窗口当前 parent；用于检测应用自行解除嵌入 */
  async windowParent(hwnd: number): Promise<{ exists: boolean; parent: number | null } | null> {
    if (!(await this.ensureStarted())) return null
    try {
      return await this.call<{ exists: boolean; parent: number | null }>('window.parent', {
        targetHwnd: hwnd
      })
    } catch {
      return null
    }
  }

  async windowInfo(hwnd: number): Promise<{
    exists: boolean
    pid?: number
    style?: number
    exstyle?: number
    class?: string
    title?: string
    parent?: number
    rect?: { left: number; top: number; right: number; bottom: number }
  } | null> {
    if (!(await this.ensureStarted())) return null
    try {
      return await this.call('window.info', { hwnd })
    } catch {
      return null
    }
  }

  async overlayAttach(params: {
    parentHwnd: number
    targetHwnd: number
    x: number
    y: number
    width: number
    height: number
  }): Promise<OverlayStateInfo | null> {
    if (!(await this.ensureStarted())) return null
    try {
      const result = await this.call<{ ok: boolean; state?: OverlayStateInfo }>(
        'window.overlayAttach',
        params
      )
      return result?.ok === true ? (result.state ?? null) : null
    } catch (error) {
      log.warn('overlayAttach 调用失败', { error: String(error) })
      return null
    }
  }

  async overlaySetBounds(params: {
    targetHwnd: number
    x: number
    y: number
    width: number
    height: number
  }): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.overlaySetBounds', params)
      return result?.ok === true
    } catch {
      return false
    }
  }

  async overlaySetVisible(targetHwnd: number, visible: boolean): Promise<void> {
    if (!(await this.ensureStarted())) return
    try {
      await this.call('window.overlaySetVisible', { targetHwnd, visible })
    } catch {
      /* ignore */
    }
  }

  async overlayDetach(targetHwnd: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.overlayDetach', { targetHwnd })
      return result?.ok === true
    } catch {
      return false
    }
  }

  async overlayRestore(state: {
    targetHwnd: number
    originalOwner: number
    style: number
    exstyle: number
    left: number
    top: number
    right: number
    bottom: number
  }): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.overlayRestore', state)
      return result?.ok === true
    } catch {
      return false
    }
  }

  /**
   * 对端是否支持某个次版本引入的方法。
   * 协议 1.0 的桥不认识 window.overlayDemote，调用前必须先看 minor。
   */
  supportsMinor(minor: number): boolean {
    const negotiated = this.negotiated
    if (!negotiated) return false
    return negotiated.minor >= minor
  }

  /**
   * 应用内浮层打开时把浮层压到主窗口之下（协议 1.1 引入）。
   * 旧桥不认识这个方法：返回 false，由调用方退化成「临时隐藏」。
   */
  async overlayDemote(targetHwnd: number, parentHwnd: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    if (!this.supportsMinor(BRIDGE_MINOR_OVERLAY_DEMOTE)) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.overlayDemote', {
        targetHwnd,
        parentHwnd
      })
      return result?.ok === true
    } catch (error) {
      log.debug('overlayDemote 调用失败', { error: String(error) })
      return false
    }
  }

  async overlayRaise(targetHwnd: number, topmost: boolean): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    try {
      const result = await this.call<{ ok: boolean }>('window.overlayRaise', {
        targetHwnd,
        topmost
      })
      return result?.ok === true
    } catch {
      return false
    }
  }

  async foregroundWindow(): Promise<number | null> {
    if (!(await this.ensureStarted())) return null
    try {
      const result = await this.call<{ hwnd: number }>('window.foreground')
      return result?.hwnd ?? null
    } catch {
      return null
    }
  }

  async windowFocus(hwnd: number): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    const result = await this.call<{ ok: boolean }>('window.focus', { hwnd })
    return result?.ok === true
  }

  async thumbBind(params: {
    parentHwnd: number
    targetHwnd: number
    x: number
    y: number
    width: number
    height: number
    clientAreaOnly?: boolean
  }): Promise<number | null> {
    if (!(await this.ensureStarted())) return null
    const result = await this.call<{ id: number }>('thumb.bind', params)
    return result?.id ?? null
  }

  async thumbUpdate(params: {
    id: number
    x: number
    y: number
    width: number
    height: number
    visible?: boolean
    clientAreaOnly?: boolean
  }): Promise<boolean> {
    if (!(await this.ensureStarted())) return false
    const result = await this.call<{ ok: boolean }>('thumb.update', params)
    return result?.ok === true
  }

  async thumbUnbind(id: number): Promise<void> {
    if (!(await this.ensureStarted())) return
    try {
      await this.call('thumb.unbind', { id })
    } catch {
      /* ignore */
    }
  }

  shutdown(): void {
    this.shuttingDown = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.reconnectAttempt = 0
    this.disconnect?.('bridge 已关闭')
    this.statusEvent = { status: 'unavailable', attempt: null, message: '桥接已关闭' }
    const child = this.child
    this.child = null
    child?.kill()
  }

  /** 首次连接、并发 RPC 与定时重连共用一个入口。轮询或用户调用不能跳过退避。 */
  private async ensureStarted(): Promise<boolean> {
    if (this.isUnavailable() || this.reconnectTimer) return false
    if (this.isAvailable()) return true
    // destroy 到 close 之间也可能有 RPC。先让旧连接失效，不能带着旧的协商结果开新管道。
    if (this.socket?.destroyed) {
      this.disconnect?.('bridge 连接断开')
      return false
    }
    if (!this.starting) {
      this.starting = this.start().finally(() => { this.starting = null })
    }
    return this.starting
  }

  private watchChild(child: ChildProcess): void {
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => log.debug('bridge stdout: ' + chunk.trim()))
    child.stderr?.on('data', (chunk: string) => log.debug('bridge stderr: ' + chunk.trim()))
    const exited = (reason: string): void => {
      if (this.child !== child) return // 迟到的 exit 不能关闭新进程的 socket
      this.child = null
      log.warn(reason)
      this.disconnect?.(reason)
      // close 先到时已有定时器，启动阶段则由 start 收口。
      if (!this.starting) this.scheduleReconnect()
    }
    child.once('exit', (code, signal) => exited('agent-bridge 退出：' + (signal ?? code)))
    child.on('error', (error) => exited('agent-bridge 启动失败：' + error.message))
  }

  private async start(): Promise<boolean> {
    if (!this.reconnectAttempt) this.broadcastStatus('connecting', '桥接连接中…')
    let reason = '无法连接 agent-bridge 管道'
    try {
      // 仅进程退出才重新 spawn。单纯的管道断开绝不能杀掉仍持有 Job Object 的桥。
      const launching = !this.child && !!this.deps.spawn
      if (launching) {
        const child = this.deps.spawn?.()
        if (!child) {
          if (this.reconnectAttempt) {
            this.scheduleReconnect()
            return false
          }
          this.markUnavailable('未找到 agent-bridge.exe，进程终止将回退到 taskkill。')
          return false
        }
        this.watchChild(child)
      }
      const child = this.child
      for (let i = 0; ; i++) {
        const result = await this.tryConnect()
        if (result === 'ready') return this.isAvailable()
        // 只有新进程的管道尚未就绪才短暂探测。hello 超时直接进入下一轮退避。
        if (!launching || result !== 'not-listening' || i >= PIPE_READY_DELAYS_MS.length) break
        if (this.shuttingDown || child !== this.child) break
        await new Promise((resolve) => setTimeout(resolve, PIPE_READY_DELAYS_MS[i]))
        if (this.shuttingDown || child !== this.child) break
      }
    } catch (error) {
      reason = String(error)
      log.warn('bridge 连接失败', { reason })
    }
    if (!this.shuttingDown && !this.fatalReason) {
      if (this.reconnectAttempt || this.deps.spawn) this.scheduleReconnect()
      else this.markUnavailable(reason)
    }
    return false
  }

  private scheduleReconnect(): void {
    if (this.isUnavailable() || this.reconnectTimer || this.isAvailable()) return
    const attempt = ++this.reconnectAttempt
    const delay = RECONNECT_BACKOFF_MS[Math.min(attempt - 1, RECONNECT_BACKOFF_MS.length - 1)]
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.ensureStarted()
    }, delay)
    this.reconnectTimer.unref?.()
    log.warn('桥接重连中', { attempt, delayMs: delay })
    this.broadcastStatus('reconnecting', `桥接重连中（第 ${attempt} 次）…`)
  }

  private tryConnect(): Promise<'ready' | 'not-listening' | 'closed'> {
    return new Promise((resolve) => {
      const socket = this.deps.connect(PIPE)
      this.socket = socket
      let buffer = '' // 每条管道独立分帧，不能把旧连接的半行拼到新 hello 上
      let connected = false
      let timer = setTimeout(() => close('bridge 管道连接超时'), CONNECT_TIMEOUT_MS)
      const close = (reason: string): void => {
        if (this.socket !== socket) return
        clearTimeout(timer)
        const wasReady = this.negotiated !== null
        this.socket = null
        this.disconnect = null
        this.negotiated = null
        this.rejectAll(new Error(reason)) // 进行中的调用只失败一次，绝不重放
        socket.destroy()
        resolve(connected ? 'closed' : 'not-listening')
        if (wasReady) this.scheduleReconnect()
      }
      this.disconnect = close
      socket.on('error', (error) => close(error.message))
      socket.once('close', () => close('bridge 连接断开'))
      socket.once('connect', () => {
        if (this.socket !== socket) return
        connected = true
        clearTimeout(timer)
        timer = setTimeout(() => close('bridge hello 握手超时'), HELLO_TIMEOUT_MS)
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => {
          if (this.socket !== socket) return
          buffer += chunk
          let index: number
          while (this.socket === socket && (index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index).trim()
            buffer = buffer.slice(index + 1)
            if (!line) continue
            if (this.negotiated) {
              this.handleLine(line)
              continue
            }
            let reply: unknown
            try {
              reply = JSON.parse(line)
            } catch {
              // 非法首包与缺失版本一样，必须明确拒绝。
              reply = null
            }
            const verdict = evaluateBridgeHello(reply)
            if (!verdict.ok) {
              close(verdict.message)
              this.markUnavailable(verdict.message, true)
              return
            }
            clearTimeout(timer)
            this.negotiated = verdict.protocol
            log.info('bridge 握手成功', { protocol: verdict.protocol, attempt: this.reconnectAttempt })
            this.reconnectAttempt = 0
            this.broadcastStatus('connected', '桥接已连接')
            resolve('ready')
          }
        })
        socket.write(JSON.stringify({
          jsonrpc: '2.0', id: 0, method: 'hello', params: { protocol: BRIDGE_PROTOCOL }
        }) + '\n')
      })
    })
  }

  private handleLine(line: string): void {
    try {
      const message = JSON.parse(line) as {
        id?: number
        result?: unknown
        error?: { message?: string }
      }
      if (typeof message.id !== 'number') return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(message.error.message ?? 'bridge error'))
      else pending.resolve(message.result)
    } catch {
      log.debug('bridge 返回非法 JSON')
    }
  }

  private call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.isAvailable()) return Promise.reject(new Error(this.fatalReason ?? 'bridge 未连接'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`bridge 调用超时: ${method}`))
      }, CALL_TIMEOUT)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
      this.socket?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`)
    })
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

/** 把桥接状态广播给渲染层（复用 evtEmbedHint 通道；sessionId 为空串表示全局状态） */
function broadcastBridgeStatus(event: BridgeStatusEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC.evtEmbedHint, { sessionId: '', reason: 'bridge-status', bridge: event })
    }
  }
}

export const bridge = new BridgeClient()
