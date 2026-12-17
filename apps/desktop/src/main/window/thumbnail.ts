import { BrowserWindow } from 'electron'
import type { SessionRecord, ThumbRectInput } from '@awp/core'
import { bridge } from '../bridge/client'
import { createLogger } from '../logger'

const log = createLogger('thumbnail')
const FOLLOW_INTERVAL = 60

/** 默认整窗预览（含标题栏），与已验证的 L2 行为一致；
 *  AWP_THUMB_CLIENT_AREA=1 可切换为仅客户区。 */
const CLIENT_AREA_ONLY = process.env.AWP_THUMB_CLIENT_AREA === '1'

interface Binding {
  sessionId: string
  targetHwnd: number
  thumbId: number
  rect: { x: number; y: number; width: number; height: number }
  visible: boolean
}

class ThumbnailManager {
  private window: BrowserWindow | null = null
  private parentHwnd = 0
  private bindings = new Map<string, Binding>()
  private pendingBinds = new Map<string, Promise<number | null>>()
  private timer: ReturnType<typeof setInterval> | null = null
  private generation = 0
  private lastBounds = ''
  private windowActive = true
  private clientSize: { width: number; height: number } | null = null

  attach(window: BrowserWindow): void {
    this.window = window
    this.parentHwnd = nativeHandleOf(window)
    this.windowActive = window.isFocused()
    this.lastBounds = boundsKey(window)

    window.on('focus', () => {
      this.windowActive = true
      void this.setAllVisible(true)
    })
    window.on('blur', () => {
      this.windowActive = false
      void this.setAllVisible(false)
    })
    window.on('minimize', () => {
      this.windowActive = false
      void this.setAllVisible(false)
    })
    window.on('restore', () => {
      setTimeout(() => {
        this.windowActive = !!this.window?.isVisible() && !this.window?.isMinimized()
        void this.setAllVisible(this.windowActive)
      }, 120)
    })
    window.on('move', () => void this.relayout())
    window.on('resize', () => {
      this.clientSize = null
      void this.relayout()
    })
    window.on('closed', () => this.dispose())
  }

  async bind(session: SessionRecord, input: ThumbRectInput): Promise<number | null> {
    if (!this.window || !this.parentHwnd || !session.hwnd) return null
    const pending = this.pendingBinds.get(session.id)
    if (pending) return pending

    const task = this.doBind(session, input).finally(() => {
      if (this.pendingBinds.get(session.id) === task) this.pendingBinds.delete(session.id)
    })
    this.pendingBinds.set(session.id, task)
    return task
  }

  private async doBind(session: SessionRecord, input: ThumbRectInput): Promise<number | null> {
    if (!this.window || !this.parentHwnd || !session.hwnd) return null
    const generation = this.generation
    const rect = this.toPhysical(input, await this.getClientSize(input))
    if (generation !== this.generation) return null
    const existing = this.bindings.get(session.id)
    if (existing && existing.targetHwnd === session.hwnd) {
      existing.rect = rect
      if (!(await this.apply(existing))) return null
      this.ensureTimer()
      return existing.thumbId
    }
    if (existing) await this.unbind(session.id)

    const visible = this.windowActive && !this.window.isMinimized()
    const id = await bridge.thumbBind({
      parentHwnd: this.parentHwnd,
      targetHwnd: session.hwnd,
      ...rect,
      clientAreaOnly: CLIENT_AREA_ONLY
    })
    if (generation !== this.generation) return null
    if (id === null) {
      log.warn('缩略图绑定失败', { sessionId: session.id, hwnd: session.hwnd })
      return null
    }

    this.bindings.set(session.id, {
      sessionId: session.id,
      targetHwnd: session.hwnd,
      thumbId: id,
      rect,
      visible
    })
    this.ensureTimer()
    if (!visible) {
      await bridge.thumbUpdate({ id, ...rect, visible: false, clientAreaOnly: CLIENT_AREA_ONLY })
    }
    log.info('缩略图已绑定', {
      sessionId: session.id,
      hwnd: session.hwnd,
      id,
      rect
    })
    return id
  }

  async update(session: SessionRecord, input: ThumbRectInput): Promise<boolean> {
    if (!session.hwnd) return false
    const existing = this.bindings.get(session.id)
    if (!existing || existing.targetHwnd !== session.hwnd) {
      return (await this.bind(session, input)) !== null
    }

    existing.rect = this.toPhysical(input, await this.getClientSize(input))
    if (this.bindings.get(session.id) !== existing) return false
    existing.visible = this.windowActive
    if (!(await this.apply(existing))) return false
    this.ensureTimer()
    return true
  }

  async unbind(sessionId: string): Promise<void> {
    const pending = this.pendingBinds.get(sessionId)
    if (pending) {
      try {
        await pending
      } catch {
        /* bind 已失败 */
      }
    }
    const binding = this.bindings.get(sessionId)
    if (!binding) return
    this.bindings.delete(sessionId)
    await bridge.thumbUnbind(binding.thumbId)
    log.info('缩略图已解绑', { sessionId, id: binding.thumbId })
    if (this.bindings.size === 0) this.stopTimer()
  }

  async setVisible(sessionId: string, visible: boolean): Promise<void> {
    const binding = this.bindings.get(sessionId)
    if (!binding) return
    binding.visible = visible
    await this.apply(binding)
  }

  /** 缩略图 ID 归旧 bridge 所有。断线直接失效，不能把旧 ID 发给新进程。 */
  invalidate(): void {
    this.generation++
    this.stopTimer()
    this.bindings.clear()
    this.pendingBinds.clear()
  }

  dispose(): void {
    this.stopTimer()
    for (const binding of this.bindings.values()) {
      void bridge.thumbUnbind(binding.thumbId)
    }
    this.bindings.clear()
    this.window = null
    this.parentHwnd = 0
  }

  private async apply(binding: Binding): Promise<boolean> {
    if (this.bindings.get(binding.sessionId) !== binding) return false
    const ok = await bridge.thumbUpdate({
      id: binding.thumbId,
      ...binding.rect,
      visible: binding.visible && this.windowActive,
      clientAreaOnly: CLIENT_AREA_ONLY
    }).catch(() => false)
    if (!ok) log.debug('缩略图更新失败', { sessionId: binding.sessionId })
    return ok && this.bindings.get(binding.sessionId) === binding
  }

  private async setAllVisible(visible: boolean): Promise<void> {
    for (const binding of this.bindings.values()) {
      binding.visible = visible
      await this.apply(binding)
    }
  }

  private async relayout(): Promise<void> {
    if (!this.window) return
    if (this.bindings.size === 0) return
    const key = boundsKey(this.window)
    if (key === this.lastBounds) return
    this.lastBounds = key
    // parent client 坐标不变，bridge 会重新换算屏幕坐标
    for (const binding of this.bindings.values()) await this.apply(binding)
  }

  private ensureTimer(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.relayout(), FOLLOW_INTERVAL)
    this.timer.unref()
  }

  private stopTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  private async getClientSize(
    input: ThumbRectInput
  ): Promise<{ width: number; height: number }> {
    if (this.clientSize) return this.clientSize
    const size = await bridge.windowClientSize(this.parentHwnd)
    if (size && size.width > 0 && size.height > 0) {
      this.clientSize = size
      return size
    }
    // bridge 不可用时按 1:1 兜底，至少不会是 1.5 倍错位
    return { width: input.viewportWidth, height: input.viewportHeight }
  }

  private toPhysical(
    input: ThumbRectInput,
    client: { width: number; height: number }
  ): Binding['rect'] {
    // 用 HWND 客户区物理尺寸 / renderer viewport CSS 尺寸得到真实比例。
    // 不能直接信 devicePixelRatio：Windows 缩放 + Electron DIP 下两者可能不一致。
    const scaleX = client.width / input.viewportWidth
    const scaleY = client.height / input.viewportHeight
    return {
      x: Math.round(input.x * scaleX),
      y: Math.round(input.y * scaleY),
      width: Math.max(1, Math.round(input.width * scaleX)),
      height: Math.max(1, Math.round(input.height * scaleY))
    }
  }
}

function boundsKey(window: BrowserWindow): string {
  const bounds = window.getBounds()
  return `${bounds.x},${bounds.y},${bounds.width},${bounds.height},${window.isMinimized()}`
}

function nativeHandleOf(window: BrowserWindow): number {
  try {
    const handle = window.getNativeWindowHandle()
    return Number(handle.readBigUInt64LE(0))
  } catch {
    return 0
  }
}

export const thumbnailManager = new ThumbnailManager()
