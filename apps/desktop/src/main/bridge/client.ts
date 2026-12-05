import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { join, resolve } from 'node:path'
import { createLogger } from '../logger'

const log = createLogger('bridge')
// 支持测试实例使用独立管道，避免两个 Electron 实例抢同一个 bridge
const PIPE = process.env.AWP_BRIDGE_PIPE || '\\\\.\\pipe\\awp-agent-bridge'
const CALL_TIMEOUT = 8000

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

function bridgePath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'agent-bridge.exe')]
    : [
        resolve(app.getAppPath(), '..', '..', 'native', 'agent-bridge', 'target', 'release', 'agent-bridge.exe'),
        resolve(app.getAppPath(), '..', '..', 'native', 'agent-bridge', 'target', 'debug', 'agent-bridge.exe')
      ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

class BridgeClient {
  private child: ChildProcess | null = null
  private socket: net.Socket | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, Pending>()
  private starting: Promise<boolean> | null = null
  /** 原生能力降级后的冷却截止时间；过了会自动再试，不再是永久失效 */
  private unavailableUntil = 0
  private static readonly RETRY_COOLDOWN = 30_000

  isAvailable(): boolean {
    return this.socket !== null && !this.socket.destroyed
  }

  /** 原生能力当前是否处于降级冷却期 */
  isUnavailable(): boolean {
    return Date.now() < this.unavailableUntil
  }

  /** 手动解除降级（例如 bridge 被重新部署后立刻重试） */
  resetUnavailable(): void {
    this.unavailableUntil = 0
  }

  private markUnavailable(reason: string): void {
    this.unavailableUntil = Date.now() + BridgeClient.RETRY_COOLDOWN
    log.warn('原生能力暂时降级', { reason, retryInMs: BridgeClient.RETRY_COOLDOWN })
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

  /** 当前 bridge 进程 PID；变化说明 bridge 崩溃后重启 */
  async bridgePid(): Promise<number | null> {
    const result = await this.ping()
    return result?.pid ?? null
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
    this.rejectAll(new Error('bridge 已关闭'))
    this.socket?.destroy()
    this.socket = null
    if (this.child) {
      try {
        this.child.kill()
      } catch {
        /* ignore */
      }
      this.child = null
    }
  }

  private async ensureStarted(): Promise<boolean> {
    if (this.isAvailable()) return true
    if (this.isUnavailable()) return false
    if (this.starting) return this.starting

    this.starting = this.start()
    const ok = await this.starting
    this.starting = null
    return ok
  }

  private async start(): Promise<boolean> {
    const exe = bridgePath()
    if (!exe) {
      this.markUnavailable('未找到 agent-bridge.exe，原生能力降级为 taskkill')
      return false
    }

    log.info('启动 agent-bridge', { exe })
    const child = spawn(exe, ['--pipe', PIPE, '--parent', String(process.pid)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => log.debug(`bridge stdout: ${chunk.trim()}`))
    child.stderr?.on('data', (chunk: string) => log.debug(`bridge stderr: ${chunk.trim()}`))
    child.on('exit', (code) => {
      log.warn('agent-bridge 退出', { code })
      this.rejectAll(new Error(`agent-bridge exited: ${code}`))
      this.socket = null
      this.child = null
    })
    child.on('error', (error) => {
      log.warn('agent-bridge 启动失败', { error: String(error) })
      this.markUnavailable('bridge 启动失败')
    })

    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (await this.tryConnect()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    log.warn('agent-bridge 连接超时')
    this.markUnavailable('bridge 连接超时')
    return false
  }

  private tryConnect(): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.connect(PIPE)
      const timer = setTimeout(() => {
        socket.destroy()
        resolve(false)
      }, 300)

      socket.once('connect', () => {
        clearTimeout(timer)
        this.socket = socket
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => this.onData(chunk))
        socket.on('close', () => {
          if (this.socket === socket) this.socket = null
          this.rejectAll(new Error('bridge 连接断开'))
        })
        socket.on('error', () => {
          if (this.socket === socket) this.socket = null
        })
        resolve(true)
      })
      socket.once('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line) this.handleLine(line)
      index = this.buffer.indexOf('\n')
    }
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
    } catch (error) {
      log.debug('bridge 返回非法 JSON', { line, error: String(error) })
    }
  }

  private call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.socket) return Promise.reject(new Error('bridge 未连接'))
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

export const bridge = new BridgeClient()
