import { BrowserWindow, screen } from 'electron'
import { IPC, type BridgeStatus, type SessionRecord, type ThumbRectInput } from '@awp/core'
import {
  bridge,
  type EmbedStateInfo,
  type OverlayStateInfo
} from '../bridge/client'
import { updateSession } from '../db/repositories'
import { createLogger } from '../logger'
import { thumbnailManager } from './thumbnail'

const log = createLogger('embed')
const HEALTH_INTERVAL = 1000
/** blur 后延迟复查前台窗口，等待 Windows 完成焦点切换 */
const BLUR_RECHECK_DELAY = 120
/** 主窗口从最小化恢复后补刷一次边界与重绘的延迟：等待 Windows 恢复动画与合成器就绪 */
const RESTORE_REPAINT_DELAY = 180
/** 跨 DPI 显示器拖拽后补刷一次边界的延迟：等待 WM_DPICHANGED 完成缩放 */
const DPI_REPAINT_DELAY = 120
/** 子窗口嵌入后复查 DComp 的延迟：给 Chromium 合成器留出初始化时间 */
const DCOMP_RECHECK_DELAY = 900
/** WS_EX_NOREDIRECTIONBITMAP：DirectComposition 窗口，SetParent 子窗口会黑屏 */
const WS_EX_NOREDIRECTIONBITMAP = 0x0020_0000

type EmbedKind = 'child' | 'overlay'

interface EmbedBinding {
  sessionId: string
  pid: number
  targetHwnd: number
  rect: { x: number; y: number; width: number; height: number }
  /** 当前是否显示（主窗口最小化、切到其它会话、应用内浮层打开时为 false） */
  visible: boolean
  /** 渲染层是否希望它显示：切换会话只把 active 置 false，嵌入关系保留 */
  active: boolean
  kind: EmbedKind
  /** bridge 记录的原始状态，用于 bridge 崩溃后还原 */
  original: EmbedStateInfo | OverlayStateInfo | null
  /** 降级不可用时的退路：应用内浮层打开期间临时隐藏 */
  hiddenByOverlay: boolean
  /** 当前处于降级态（owner 被我们主动清零，浮层压在主窗口之下） */
  degraded: boolean
  /** 浮层打开或最小化期间是否收到了新的目标矩形，恢复时需补同步一次 */
  boundsDirty?: boolean
  /** 最近一次来自渲染层的逻辑坐标（CSS px），跨 DPI 切换时用于立即重算物理矩形 */
  lastInput?: ThumbRectInput
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

class EmbedManager {
  private window: BrowserWindow | null = null
  private parentHwnd = 0
  private bindings = new Map<string, EmbedBinding>()
  private pending = new Map<string, Promise<boolean>>()
  /** 原生操作可能已改变窗口但尚未回包，发起前先保存一份可用于解除嵌入的快照。 */
  private attaching = new Map<string, EmbedBinding>()
  /** 渲染层期望的可见性；切换会话时为 false，用于处理「嵌入尚未完成就切走」的竞态 */
  private requested = new Map<string, boolean>()
  private clientSize: { width: number; height: number } | null = null
  /** 主窗口是否最小化：只影响实际显示，不改渲染层的 active 期望 */
  private minimized = false
  /** 应用内浮层（设置面板等）是否打开：打开时被接管的窗口必须让位 */
  private appOverlayOpen = false
  private healthTimer: ReturnType<typeof setInterval> | null = null
  private blurTimer: ReturnType<typeof setTimeout> | null = null
  private restoreTimer: ReturnType<typeof setTimeout> | null = null
  private dpiTimer: ReturnType<typeof setTimeout> | null = null
  private lastScaleFactor: number | null = null
  private overlayMoveInFlight = false
  private overlayMovePending = false
  private overlayMoveNeedsRecalc = false
  private generation = 0
  private interrupted = new Map<string, EmbedBinding>()
  private cleanup: Promise<void> = Promise.resolve()

  /** P2-4：断线立刻撤销 L3 意图，不等 2s 心跳。旧的异步检查也不能跨连接重新 attach。 */
  onBridgeStatus(status: BridgeStatus): void {
    if (status === 'connected') {
      if (this.interrupted.size) this.cleanup = this.releaseInterrupted(this.generation)
      return
    }
    if (status === 'connecting') return
    this.generation++
    this.stopHealthCheck()
    if (this.blurTimer) {
      clearTimeout(this.blurTimer)
      this.blurTimer = null
    }
    if (this.restoreTimer) {
      clearTimeout(this.restoreTimer)
      this.restoreTimer = null
    }
    if (this.dpiTimer) {
      clearTimeout(this.dpiTimer)
      this.dpiTimer = null
    }
    this.overlayMovePending = false
    this.overlayMoveNeedsRecalc = false
    for (const [id, binding] of this.bindings) this.interrupted.set(id, binding)
    for (const [id, binding] of this.attaching) this.interrupted.set(id, binding)
    const sessions = new Set([...this.bindings.keys(), ...this.pending.keys(), ...this.attaching.keys()])
    this.attaching.clear()
    this.bindings.clear()
    this.pending.clear()
    this.requested.clear()
    for (const id of sessions) broadcastEmbedLost(id, 'bridge-unavailable')
  }

  /** 只把幸存的外部窗口还给桌面。PID 或父窗口改变时绝不操作复用的 HWND。 */
  private async releaseInterrupted(generation: number): Promise<void> {
    for (const [id, binding] of this.interrupted) {
      const info = await bridge.windowInfo(binding.targetHwnd)
      if (generation !== this.generation) return
      if (info?.exists && binding.pid && info.pid === binding.pid && info.parent === this.parentHwnd) {
        await this.restoreOriginal(binding)
        if (generation !== this.generation) return
      }
      this.interrupted.delete(id)
    }
  }

  private readScaleFactor(window: BrowserWindow): number | null {
    try {
      if (typeof window.getBounds !== 'function' || typeof screen?.getDisplayMatching !== 'function') {
        return null
      }
      return screen.getDisplayMatching(window.getBounds()).scaleFactor
    } catch {
      return null
    }
  }

  attach(window: BrowserWindow): void {
    this.window = window
    this.parentHwnd = nativeHandleOf(window)
    this.lastScaleFactor = this.readScaleFactor(window)
    window.on('resize', () => {
      this.clientSize = null
      this.lastScaleFactor = this.readScaleFactor(window)
    })
    // 浮层嵌入是独立顶层窗口，主窗口移动时必须重算屏幕坐标；
    // 跨 DPI 显示器拖拽时先清 clientSize 并用 lastInput 重算物理尺寸，避免先弹出旧 DPI 尺寸的窗口。
    window.on('move', () => {
      const nextScale = this.readScaleFactor(window)
      const dpiChanged =
        nextScale !== null && this.lastScaleFactor !== null && nextScale !== this.lastScaleFactor
      if (dpiChanged) {
        this.lastScaleFactor = nextScale
        this.clientSize = null
        this.scheduleDpiRepaint()
      }
      void this.reapplyOverlays(dpiChanged)
      if (window.isFocused()) void this.raiseOverlays(true)
    })
    // Electron 的 DirectComposition 表面可能盖住 owned window；切走一段时间再切回时
    // 外部窗口合成表面可能挂起或失同步，聚焦/显示时主动重同步边界并恢复层级。
    window.on('focus', () => {
      void this.raiseOverlays(true)
      void this.repaintVisibleBindings(true)
    })
    window.on('show', () => {
      if (window.isFocused()) {
        void this.raiseOverlays(true)
        void this.repaintVisibleBindings(true)
      }
    })
    window.on('blur', () => void this.handleBlur())
    window.on('minimize', () => void this.setAllVisible(false))
    window.on('restore', () => void this.setAllVisible(true))
    // 渲染层重载：应用内浮层状态随之作废，避免浮层一直停在降级态
    window.webContents.on?.('did-start-loading', () => {
      void this.setAppOverlay(false)
    })
    window.on('closed', () => this.dispose())
  }

  isEmbedded(sessionId: string): boolean {
    return this.bindings.has(sessionId) || this.pending.has(sessionId)
  }

  async embed(session: SessionRecord, input: ThumbRectInput): Promise<boolean> {
    if (!this.window || !this.parentHwnd || !session.hwnd) return false
    const generation = this.generation
    await this.cleanup
    if (generation !== this.generation || !bridge.isAvailable()) return false
    this.requested.set(session.id, true)
    const pending = this.pending.get(session.id)
    if (pending) return pending

    const task = this.doEmbed(session, input).finally(() => {
      if (this.pending.get(session.id) === task) this.pending.delete(session.id)
    })
    this.pending.set(session.id, task)
    return task
  }

  private async doEmbed(session: SessionRecord, input: ThumbRectInput): Promise<boolean> {
    if (!session.hwnd) return false
    const generation = this.generation
    // 嵌入与 DWM 缩略图互斥，避免原生子窗口和浮层叠在一起
    await thumbnailManager.unbind(session.id)

    const rect = this.toPhysical(input, await this.getClientSize(input))
    if (generation !== this.generation) return false
    const existing = this.bindings.get(session.id)
    if (existing && existing.targetHwnd === session.hwnd) {
      existing.rect = rect
      existing.lastInput = input
      existing.active = true
      // 显示状态不能在这里直接置 true：应用内浮层打开或主窗口最小化时都不该显示
      const ok = await this.applyBounds(existing)
      if (ok) await this.syncVisibility(existing)
      return ok
    }
    if (existing) await this.detachBinding(existing)
    if (generation !== this.generation) return false

    const binding = await this.attachBinding(
      session.id,
      session.pid ?? 0,
      session.hwnd,
      rect,
      this.requested.get(session.id) ?? true
    )
    if (!binding) {
      log.warn('窗口嵌入失败', {
        sessionId: session.id,
        hwnd: session.hwnd,
        parentHwnd: this.parentHwnd,
        agentId: session.agentId
      })
      return false
    }
    if (generation !== this.generation) return false
    binding.lastInput = input
    this.bindings.set(session.id, binding)
    this.startHealthCheck()
    // 子窗口嵌入可能踩到 DComp 判定时序坑：窗口刚起来时还没有 WS_EX_NOREDIRECTIONBITMAP，
    // 被误判成 child 后 SetParent 会黑屏。延迟复查一次，若已变成 DComp 则改走浮层嵌入。
    if (binding.kind === 'child') this.scheduleDcompRecheck(binding)
    // attach 会强制显示窗口；如果渲染层已经切走，立刻隐藏，但保留嵌入关系
    await this.syncVisibility(binding)
    if (binding.kind === 'overlay') {
      // 目标应用仍在使用 DirectComposition：浮层嵌入可用性较差，提示用户重启应用
      broadcastEmbedHint(session.id, 'overlay-dcomp')
    }
    log.info(binding.kind === 'overlay' ? '窗口已浮层嵌入' : '窗口已子窗口嵌入', {
      sessionId: session.id,
      hwnd: session.hwnd,
      rect
    })
    return true
  }

  /**
   * 根据目标窗口样式选择嵌入方式：
   * - 普通窗口（有重定向表面）用 SetParent 子窗口嵌入，随主窗口裁剪 / 移动；
   * - DirectComposition 窗口（WS_EX_NOREDIRECTIONBITMAP）作为子窗口会黑屏，
   *   退化为浮层（改 owner + 覆盖预览区）。
   */
  private async attachBinding(
    sessionId: string,
    pid: number,
    hwnd: number,
    rect: Rect,
    active = true
  ): Promise<EmbedBinding | null> {
    const generation = this.generation
    const info = await bridge.windowInfo(hwnd)
    if (!info?.exists || generation !== this.generation) return null
    const exstyle = info?.exstyle ?? 0
    const dcomp = (exstyle & WS_EX_NOREDIRECTIONBITMAP) !== 0
    const kind: EmbedKind = dcomp ? 'overlay' : 'child'
    // 窗口可能由 launcher 转发创建，以窗口真实所属进程为准（用于窗口重建后重新定位）
    const ownerPid = typeof info?.pid === 'number' && info.pid > 0 ? info.pid : pid
    if (dcomp) {
      log.warn('目标窗口使用 DirectComposition，退化为浮层嵌入', {
        sessionId,
        hwnd,
        exstyle: `0x${exstyle.toString(16)}`
      })
    }

    const { style, parent } = info
    const binding: EmbedBinding = {
      sessionId, pid: ownerPid, targetHwnd: hwnd, rect, visible: active, active, kind, original: null,
      hiddenByOverlay: false, degraded: false
    }
    if (info.rect && style !== undefined && parent !== undefined && info.exstyle !== undefined) {
      const saved = { style, exstyle, rect: info.rect }
      binding.original = kind === 'overlay'
        ? { ...saved, originalOwner: parent }
        : { ...saved, originalParent: parent }
    }
    this.attaching.set(sessionId, binding)
    try {
      const params = { parentHwnd: this.parentHwnd, targetHwnd: hwnd, ...rect }
      const original = kind === 'overlay'
        ? await bridge.overlayAttach(params)
        : await bridge.embedWindow(params)
      if (!original || generation !== this.generation) return null
      binding.original = original
      if (kind === 'overlay') {
        await this.raiseBinding(binding, this.window?.isFocused() === true)
      }
      return generation === this.generation ? binding : null
    } finally {
      if (this.attaching.get(sessionId) === binding) this.attaching.delete(sessionId)
    }
  }

  /**
   * 延迟复查 child 嵌入目标的 DComp 标志。
   * Chromium 窗口刚创建时合成器尚未初始化，exstyle 可能还没带上
   * WS_EX_NOREDIRECTIONBITMAP，导致首次被误判为 child（SetParent 后黑屏）。
   * 这里等窗口稳定后再读一次：若确为 DComp、且当前绑定仍是同一 hwnd 的 child，
   * 就先还原 child 再重新嵌入，让判定落到 overlay 路径（不黑屏）。
   */
  private scheduleDcompRecheck(binding: EmbedBinding): void {
    setTimeout(() => {
      const current = this.bindings.get(binding.sessionId)
      // 绑定已被替换 / 解绑 / 已切成浮层：不再干预
      if (!current || current !== binding || current.kind !== 'child') return
      if (current.targetHwnd !== binding.targetHwnd) return
      void (async () => {
        const info = await bridge.windowInfo(binding.targetHwnd)
        if (!info || info.exists === false) return
        const dcomp = ((info.exstyle ?? 0) & WS_EX_NOREDIRECTIONBITMAP) !== 0
        if (!dcomp) return
        // 二次确认绑定未被用户操作改动，避免与手动切换打架
        if (this.bindings.get(binding.sessionId) !== binding || binding.kind !== 'child') return
        log.info('child 嵌入复查发现 DComp 窗口，改走浮层嵌入', {
          sessionId: binding.sessionId,
          hwnd: binding.targetHwnd,
          exstyle: `0x${(info.exstyle ?? 0).toString(16)}`
        })
        // detach 会清掉 requested，先记住渲染层当前是否仍希望显示
        const wasActive = this.requested.get(binding.sessionId) ?? binding.active
        const rect = binding.rect
        const pid = binding.pid
        const hwnd = binding.targetHwnd
        const generation = this.generation
        await this.detach(binding.sessionId)
        if (this.generation !== generation) return
        const next = await this.attachBinding(binding.sessionId, pid, hwnd, rect, wasActive)
        if (next && this.generation === generation) {
          this.bindings.set(binding.sessionId, next)
          this.startHealthCheck()
          // 恢复渲染层的可见意图：查询期间用户可能已切走会话
          this.requested.set(binding.sessionId, wasActive)
          await this.syncVisibility(next)
          await this.raiseBinding(next, true)
          if (next.kind === 'overlay') broadcastEmbedHint(binding.sessionId, 'overlay-dcomp')
        }
      })().catch((error) => log.debug('嵌入复查中断', { error: String(error) }))
    }, DCOMP_RECHECK_DELAY).unref?.()
  }

  private async applyBounds(binding: EmbedBinding): Promise<boolean> {
    if (binding.kind === 'overlay') {
      return bridge.overlaySetBounds({ targetHwnd: binding.targetHwnd, ...binding.rect })
    }
    return bridge.embedSetBounds({ targetHwnd: binding.targetHwnd, ...binding.rect })
  }

  private async setBindingVisible(binding: EmbedBinding, visible: boolean): Promise<void> {
    if (binding.kind === 'overlay') {
      await bridge.overlaySetVisible(binding.targetHwnd, visible)
    } else {
      await bridge.embedSetVisible(binding.targetHwnd, visible)
    }
  }

  async update(session: SessionRecord, input: ThumbRectInput): Promise<boolean> {
    // 旧的 resize、重绘和切回会话只能移动已有绑定，不能创建新的嵌入。
    const binding = this.bindings.get(session.id)
    if (!binding || binding.targetHwnd !== session.hwnd) return false
    binding.lastInput = input
    binding.rect = this.toPhysical(input, await this.getClientSize(input))
    if (this.bindings.get(session.id) !== binding) return false
    // 应用内浮层（设置页 / 体检 / 向导等）打开或主窗口最小化期间，
    // 只记录最新矩形，不调用 SetWindowPos 或重新显示/激活被接管窗口，防止把用户拉回嵌入窗口。
    if (this.appOverlayOpen || this.minimized) {
      binding.boundsDirty = true
      return true
    }
    const ok = await this.applyBounds(binding)
    if (ok && !binding.active && this.bindings.get(session.id) === binding) {
      await this.setVisible(session.id, true)
    }
    return ok
  }

  async setVisible(sessionId: string, visible: boolean): Promise<void> {
    this.requested.set(sessionId, visible)
    const binding = this.bindings.get(sessionId)
    if (!binding) return
    binding.active = visible
    // 显示与否由「渲染层期望 + 主窗口是否最小化 + 有没有应用内浮层」共同决定
    await this.syncVisibility(binding)
    // 隐藏时如果键盘焦点还在目标窗口，交回工作台，否则按键会继续发给不可见窗口
    if (!visible) this.window?.webContents.focus()
  }

  /**
   * 渲染层通知：应用内浮层（设置面板 / 体检 / 首次向导 / 二次确认）打开或关闭。
   *
   * 打开期间，被接管的第三方窗口必须让位，否则会盖住工作台自己的界面：
   * - 浮层嵌入（overlay）：退出 TOPMOST 并压到主窗口之下，浮层本身继续运行；
   * - 子窗口嵌入（child）：子窗口永远画在主窗口内容之上，只能临时隐藏。
   * 关闭时全部恢复原状：浮层重新挂回主窗口并置顶，子窗口重新显示。
   */
  async setAppOverlay(open: boolean): Promise<void> {
    if (this.appOverlayOpen === open) return
    this.appOverlayOpen = open
    log.info(open ? '应用内浮层打开，被接管窗口让位' : '应用内浮层关闭，被接管窗口恢复')
    for (const binding of this.bindings.values()) {
      // 仅在浮层打开期间收到过新矩形时补同步一次，再恢复层级与显隐
      if (!open && binding.boundsDirty) {
        binding.boundsDirty = false
        await this.applyBounds(binding)
      }
      await this.raiseBinding(binding, this.window?.isFocused() === true)
      await this.syncVisibility(binding)
    }
  }

  /** 绑定当前是否应该显示：渲染层期望 + 主窗口没最小化 + 没被应用内浮层压住 */
  private shouldShow(binding: EmbedBinding): boolean {
    if (!binding.active) return false
    if (this.minimized) return false
    // 子窗口嵌入的窗口永远画在主窗口内容之上，只能临时隐藏；
    // 浮层走降级（压到主窗口之下），只有降级不可用时才退化成隐藏。
    if (this.appOverlayOpen && (binding.kind === 'child' || binding.hiddenByOverlay)) return false
    return true
  }

  /** 让绑定的实际显示状态与当前状态对齐 */
  private async syncVisibility(binding: EmbedBinding): Promise<void> {
    const next = this.shouldShow(binding)
    if (next === binding.visible) return
    binding.visible = next
    await this.setBindingVisible(binding, next)
    // 从隐藏切回显示（切换 Tab / 恢复主窗口 / 关闭浮层）时补刷一次边界与重绘，
    // 避免 Chromium / DirectComposition 窗口停在黑屏或需要用户手动点「重绘」。
    if (next && !this.appOverlayOpen) {
      binding.boundsDirty = false
      await this.applyBounds(binding)
      if (binding.kind === 'overlay') {
        await this.raiseBinding(binding, this.window?.isFocused() === true)
      }
    }
  }

  /** 对当前应显示的绑定主动重同步边界并重绘（用于最小化恢复、切回主窗口） */
  private async repaintVisibleBindings(focused = this.window?.isFocused() === true): Promise<void> {
    if (this.minimized || this.appOverlayOpen) return
    const generation = this.generation
    for (const binding of this.bindings.values()) {
      if (generation !== this.generation || this.minimized || this.appOverlayOpen) return
      if (!this.shouldShow(binding)) continue
      binding.boundsDirty = false
      await this.applyBounds(binding)
      if (binding.kind === 'overlay') {
        await this.raiseBinding(binding, focused)
      }
    }
  }

  async detach(sessionId: string): Promise<void> {
    const pending = this.pending.get(sessionId)
    if (pending) {
      try {
        await pending
      } catch {
        /* ignore */
      }
    }
    const binding = this.bindings.get(sessionId)
    if (!binding) {
      this.requested.delete(sessionId)
      return
    }
    await this.detachBinding(binding)
  }

  private async detachBinding(binding: EmbedBinding): Promise<void> {
    const { sessionId } = binding
    this.bindings.delete(sessionId)
    this.requested.delete(sessionId)
    this.stopHealthCheckIfIdle()

    const ok = binding.kind === 'overlay'
      ? await bridge.overlayDetach(binding.targetHwnd)
      : await bridge.detachWindow(binding.targetHwnd)
    if (!ok) await this.restoreOriginal(binding)
    log.info('窗口已还原', { sessionId, hwnd: binding.targetHwnd, kind: binding.kind })
  }

  dispose(): void {
    this.generation++
    this.appOverlayOpen = false
    this.minimized = false
    this.interrupted.clear()
    this.attaching.clear()
    this.pending.clear()
    this.stopHealthCheck()
    if (this.blurTimer) {
      clearTimeout(this.blurTimer)
      this.blurTimer = null
    }
    if (this.restoreTimer) {
      clearTimeout(this.restoreTimer)
      this.restoreTimer = null
    }
    if (this.dpiTimer) {
      clearTimeout(this.dpiTimer)
      this.dpiTimer = null
    }
    this.overlayMovePending = false
    this.overlayMoveNeedsRecalc = false
    this.lastScaleFactor = null
    for (const binding of this.bindings.values()) {
      if (binding.kind === 'overlay') {
        void bridge.overlayDetach(binding.targetHwnd).then((ok) => {
          if (!ok && binding.original) {
            void bridge.overlayRestore({
              targetHwnd: binding.targetHwnd,
              ...flattenOverlay(binding.original as OverlayStateInfo)
            })
          }
        })
      } else {
        void bridge.detachWindow(binding.targetHwnd).then((ok) => {
          if (!ok && binding.original) {
            void bridge.restoreEmbed({
              targetHwnd: binding.targetHwnd,
              ...flatten(binding.original as EmbedStateInfo)
            })
          }
        })
      }
    }
    this.bindings.clear()
    this.requested.clear()
    this.window = null
    this.parentHwnd = 0
  }

  /** 主窗口最小化 / 还原：只影响实际显示，不改渲染层的 active 期望 */
  private async setAllVisible(visible: boolean): Promise<void> {
    this.minimized = !visible
    if (this.restoreTimer) {
      clearTimeout(this.restoreTimer)
      this.restoreTimer = null
    }
    if (this.dpiTimer) {
      clearTimeout(this.dpiTimer)
      this.dpiTimer = null
    }
    for (const binding of this.bindings.values()) {
      await this.syncVisibility(binding)
    }
    if (!visible) return

    const generation = this.generation
    await this.repaintVisibleBindings()
    // Windows 恢复动画结束前 DComp/Chromium 合成表面可能尚未重建，延时再补刷一次
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = null
      if (generation !== this.generation) return
      void this.repaintVisibleBindings().catch((error) => log.debug('恢复重绘中断', { error: String(error) }))
    }, RESTORE_REPAINT_DELAY)
    this.restoreTimer.unref?.()
  }

  /**
   * 让单个浮层回到应有的层级。
   * 应用内浮层打开时：浮层退出 TOPMOST 并压到主窗口之下，把位置让给设置面板。
   */
  private async raiseBinding(binding: EmbedBinding, topmost: boolean): Promise<void> {
    if (binding.kind !== 'overlay') return
    if (this.appOverlayOpen) {
      const demoted = await bridge.overlayDemote(binding.targetHwnd, this.parentHwnd)
      if (demoted) {
        binding.degraded = true
        return
      }
      // 旧桥（协议 1.0）不支持降级：退化成临时隐藏，保证工作台自己的界面不被遮挡
      binding.hiddenByOverlay = true
      log.warn('浮层降级不可用，改为临时隐藏', {
        sessionId: binding.sessionId,
        hwnd: binding.targetHwnd
      })
      return
    }
    binding.hiddenByOverlay = false
    binding.degraded = false
    await bridge.overlayRaise(binding.targetHwnd, topmost)
  }

  private scheduleDpiRepaint(): void {
    if (this.dpiTimer) clearTimeout(this.dpiTimer)
    const generation = this.generation
    this.dpiTimer = setTimeout(() => {
      this.dpiTimer = null
      if (generation !== this.generation || this.minimized || this.appOverlayOpen) return
      this.clientSize = null
      void this.reapplyOverlays(true)
    }, DPI_REPAINT_DELAY)
    this.dpiTimer.unref?.()
  }

  private async reapplyOverlays(recalc = false): Promise<void> {
    if (recalc) this.overlayMoveNeedsRecalc = true
    if (this.overlayMoveInFlight) {
      // 拖拽期间合并高频 move 事件：等当前 IPC 返回后只追发最新一次位置/尺寸
      this.overlayMovePending = true
      return
    }
    this.overlayMoveInFlight = true
    const generation = this.generation
    try {
      do {
        this.overlayMovePending = false
        const shouldRecalc = this.overlayMoveNeedsRecalc
        this.overlayMoveNeedsRecalc = false
        for (const binding of this.bindings.values()) {
          if (generation !== this.generation) return
          if (binding.kind !== 'overlay' || !binding.active) continue
          if (shouldRecalc && binding.lastInput) {
            const client = await this.getClientSize(binding.lastInput)
            if (generation !== this.generation || this.bindings.get(binding.sessionId) !== binding) {
              continue
            }
            binding.rect = this.toPhysical(binding.lastInput, client)
          }
          await bridge.overlaySetBounds({ targetHwnd: binding.targetHwnd, ...binding.rect })
        }
      } while (this.overlayMovePending && generation === this.generation)
    } finally {
      this.overlayMoveInFlight = false
    }
  }

  private async raiseOverlays(topmost: boolean): Promise<void> {
    for (const binding of this.bindings.values()) {
      if (binding.kind !== 'overlay' || !binding.active) continue
      await this.raiseBinding(binding, topmost)
    }
  }

  /** 焦点离开主窗口：如果前台既不是主窗口也不是浮层目标本身，立刻取消置顶 */
  private async handleBlur(): Promise<void> {
    const syncTopmost = async (): Promise<void> => {
      const overlays = [...this.bindings.values()].filter(
        (binding) => binding.kind === 'overlay' && binding.active
      )
      if (overlays.length === 0) return
      const foreground = await bridge.foregroundWindow()
      const keepTopmost =
        foreground !== null &&
        (foreground === this.parentHwnd ||
          overlays.some((binding) => binding.targetHwnd === foreground))
      if (!keepTopmost) await this.raiseOverlays(false)
    }

    await syncTopmost()
    // Win32 blur 触发瞬间前台窗口句柄可能尚未切换完成，延时再复查一次，
    // 防止用户切到其他应用时浮层与工作台仍残留 HWND_TOPMOST。
    if (this.blurTimer) clearTimeout(this.blurTimer)
    this.blurTimer = setTimeout(() => {
      this.blurTimer = null
      void syncTopmost().catch(() => {})
    }, BLUR_RECHECK_DELAY)
    this.blurTimer.unref?.()
  }

  /* --------------------------- 同一管道内的窗口重建 -------------------------- */

  private startHealthCheck(): void {
    if (this.healthTimer) return
    this.healthTimer = setInterval(() => {
      void this.healthCheck().catch((error) => log.debug('嵌入检查中断', { error: String(error) }))
    }, HEALTH_INTERVAL)
    this.healthTimer.unref?.()
  }

  private stopHealthCheck(): void {
    if (this.healthTimer) clearInterval(this.healthTimer)
    this.healthTimer = null
  }

  private stopHealthCheckIfIdle(): void {
    if (this.bindings.size === 0) this.stopHealthCheck()
  }

  private async healthCheck(): Promise<void> {
    if (this.bindings.size === 0) {
      this.stopHealthCheck()
    if (this.blurTimer) {
      clearTimeout(this.blurTimer)
      this.blurTimer = null
    }
      return
    }
    // bridge 断开由管道生命周期同步通知。这里仅在原连接内跟踪目标应用窗口。
    for (const binding of [...this.bindings.values()]) {
      const alive = await bridge.windowExists(binding.targetHwnd)
      if (this.bindings.get(binding.sessionId) !== binding) continue
      if (alive === false) {
        await this.recoverWindow(binding)
        continue
      }
      // 子窗口嵌入才需要校验 parent；浮层嵌入检查 owner
      if (binding.kind === 'overlay') {
        const info = await bridge.windowInfo(binding.targetHwnd)
        if (this.bindings.get(binding.sessionId) !== binding) continue
        // 降级期间 owner 是我们自己清零的：不是目标应用解除嵌入，不能当成嵌入丢失
        if (binding.degraded) continue
        if (info?.exists && (info.parent ?? 0) !== this.parentHwnd) {
          this.bindings.delete(binding.sessionId)
          this.stopHealthCheckIfIdle()
          log.warn('目标应用已解除浮层嵌入', {
            sessionId: binding.sessionId,
            hwnd: binding.targetHwnd,
            owner: info.parent,
            expected: this.parentHwnd
          })
          broadcastEmbedLost(binding.sessionId, 'overlay-owner-restored')
        }
        continue
      }
      const parent = await bridge.windowParent(binding.targetHwnd)
      if (this.bindings.get(binding.sessionId) !== binding) continue
      if (parent && parent.exists && parent.parent !== this.parentHwnd) {
        this.bindings.delete(binding.sessionId)
        this.stopHealthCheckIfIdle()
        log.warn('目标应用已解除子窗口嵌入', {
          sessionId: binding.sessionId,
          hwnd: binding.targetHwnd,
          parent: parent.parent,
          expected: this.parentHwnd
        })
        broadcastEmbedLost(binding.sessionId, 'target-restored-parent')
      }
    }

    // 浮层层级：严格以 Win32 前台窗口为准。只有主窗口或浮层自身处于前台时才置顶；
    // 切到其他应用时立刻取消 TOPMOST，避免压盖其他桌面窗口。
    const overlays = [...this.bindings.values()].filter(
      (binding) => binding.kind === 'overlay' && binding.active
    )
    if (overlays.length > 0) {
      const foreground = await bridge.foregroundWindow()
      const keepTopmost =
        foreground !== null &&
        (foreground === this.parentHwnd ||
          overlays.some((binding) => binding.targetHwnd === foreground))
      await this.raiseOverlays(keepTopmost)
    }
  }

  /** 应用重建顶层窗口：按进程重新找窗口并嵌入 */
  private async recoverWindow(binding: EmbedBinding): Promise<void> {
    const generation = this.generation
    this.bindings.delete(binding.sessionId)
    if (!binding.pid) {
      this.stopHealthCheckIfIdle()
      return
    }
    const found = await bridge.windowFind(binding.pid)
    if (this.generation !== generation) return
    const window = found?.window as { hwnd?: number } | undefined
    if (!window || typeof window.hwnd !== 'number') {
      log.warn('嵌入目标窗口已消失且未找到新窗口', {
        sessionId: binding.sessionId,
        pid: binding.pid
      })
      this.stopHealthCheckIfIdle()
      return
    }
    const next = await this.attachBinding(
      binding.sessionId,
      binding.pid,
      window.hwnd,
      binding.rect,
      binding.active
    )
    if (!next || this.generation !== generation) {
      this.stopHealthCheckIfIdle()
      return
    }
    this.bindings.set(binding.sessionId, next)
    await this.syncVisibility(next)
    updateSession(binding.sessionId, { hwnd: window.hwnd })
    log.info('目标窗口重建后已重新嵌入', {
      sessionId: binding.sessionId,
      hwnd: window.hwnd,
      kind: next.kind
    })
  }

  private async restoreOriginal(binding: EmbedBinding): Promise<void> {
    if (binding.kind === 'overlay' && binding.original) {
      await bridge.overlayRestore({
        targetHwnd: binding.targetHwnd,
        ...flattenOverlay(binding.original as OverlayStateInfo)
      })
    } else if (binding.original) {
      await bridge.restoreEmbed({
        targetHwnd: binding.targetHwnd,
        ...flatten(binding.original as EmbedStateInfo)
      })
    }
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
    return { width: input.viewportWidth, height: input.viewportHeight }
  }

  private toPhysical(
    input: ThumbRectInput,
    client: { width: number; height: number }
  ): Rect {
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

function nativeHandleOf(window: BrowserWindow): number {
  try {
    return Number(window.getNativeWindowHandle().readBigUInt64LE(0))
  } catch {
    return 0
  }
}

function broadcastEmbedLost(sessionId: string, reason: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.evtEmbedLost, { sessionId, reason })
  }
}

/** 非致命提示（例如浮层回退），不改变嵌入状态 */
function broadcastEmbedHint(sessionId: string, reason: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.evtEmbedHint, { sessionId, reason })
  }
}

function flatten(state: EmbedStateInfo): {
  originalParent: number
  style: number
  exstyle: number
  left: number
  top: number
  right: number
  bottom: number
} {
  return {
    originalParent: state.originalParent,
    style: state.style,
    exstyle: state.exstyle,
    left: state.rect.left,
    top: state.rect.top,
    right: state.rect.right,
    bottom: state.rect.bottom
  }
}

function flattenOverlay(state: OverlayStateInfo): {
  originalOwner: number
  style: number
  exstyle: number
  left: number
  top: number
  right: number
  bottom: number
} {
  return {
    originalOwner: state.originalOwner,
    style: state.style,
    exstyle: state.exstyle,
    left: state.rect.left,
    top: state.rect.top,
    right: state.rect.right,
    bottom: state.rect.bottom
  }
}

export const embedManager = new EmbedManager()
