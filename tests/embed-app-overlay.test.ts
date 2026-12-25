import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { SessionRecord } from '../packages/core/src/types'
import { bridge } from '../apps/desktop/src/main/bridge/client'
import { embedManager } from '../apps/desktop/src/main/window/embed'
import { thumbnailManager } from '../apps/desktop/src/main/window/thumbnail'
import { BrowserWindow } from './electron-stub.mjs'

/**
 * 应用内浮层（设置面板 / 体检 / 首次向导 / 二次确认）与被接管窗口的层级关系。
 *
 * 背景：被接管的第三方 GUI 窗口有两种嵌入形态。
 * - overlay：独立顶层窗口，owner 是工作台主窗口，靠 TOPMOST 补偿 Chromium 合成器；
 *   设置面板渲染在同一个 BrowserWindow 里，主窗口没失焦，浮层仍是 TOPMOST，
 *   于是盖住设置界面。
 * - child：SetParent 子窗口，永远画在主窗口内容之上，只能临时隐藏。
 *
 * 这里锁住两条路径在「应用内浮层开 / 关」时的层级与显隐行为。
 */

const session = { id: 'preview', hwnd: 123, pid: 456 } as SessionRecord
const rect = {
  sessionId: session.id, x: 5, y: 10, width: 400, height: 300, dpr: 1,
  viewportWidth: 1280, viewportHeight: 800
}
const state = {
  style: 1, exstyle: 2, rect: { left: 3, top: 4, right: 100, bottom: 200 },
  originalParent: 0, originalOwner: 0
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

interface Calls {
  demote: Array<{ targetHwnd: number; parentHwnd: number }>
  raise: Array<{ targetHwnd: number; topmost: boolean }>
  visible: Array<{ targetHwnd: number; visible: boolean }>
}

interface PreviewOptions {
  kind?: 'child' | 'overlay'
  /** 浮层降级是否可用（旧桥不支持时为 false） */
  demoteOk?: boolean
}

function preview(t: TestContext, options: PreviewOptions = {}) {
  const kind = options.kind ?? 'overlay'
  const demoteOk = options.demoteOk ?? true
  const calls: Calls = { demote: [], raise: [], visible: [] }
  const lost: string[] = []
  let demoted = false
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(321n)
  const win = Object.assign(new EventEmitter(), {
    getNativeWindowHandle: () => handle,
    isDestroyed: () => false,
    isFocused: () => true,
    isMinimized: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    webContents: {
      send(channel: string, payload: { sessionId: string; reason: string }) {
        if (channel === 'evt:embed:lost' && payload.sessionId === session.id) lost.push(payload.reason)
      },
      focus() {}
    }
  })
  t.mock.method(BrowserWindow, 'getAllWindows', () => [win])
  t.mock.method(bridge, 'isAvailable', () => true)
  t.mock.method(bridge, 'windowClientSize', async () => ({ width: 1280, height: 800 }))
  t.mock.method(bridge, 'foregroundWindow', async () => null)
  t.mock.method(bridge, 'windowInfo', async () => ({
    // 降级后 owner 被清零：真实 bridge 里就是这样
    exists: true, pid: 456, parent: demoted ? 0 : 321, exstyle: kind === 'child' ? 0 : 0x0020_0000
  }))
  t.mock.method(bridge, 'overlayAttach', async () => state)
  t.mock.method(bridge, 'embedWindow', async () => state)
  t.mock.method(bridge, 'overlayRaise', async (targetHwnd: number, topmost: boolean) => {
    calls.raise.push({ targetHwnd, topmost })
    return true
  })
  t.mock.method(bridge, 'overlayDemote', async (targetHwnd: number, parentHwnd: number) => {
    calls.demote.push({ targetHwnd, parentHwnd })
    if (demoteOk) demoted = true
    return demoteOk
  })
  t.mock.method(bridge, 'overlaySetVisible', async (targetHwnd: number, visible: boolean) => {
    calls.visible.push({ targetHwnd, visible })
  })
  t.mock.method(bridge, 'embedSetVisible', async (targetHwnd: number, visible: boolean) => {
    calls.visible.push({ targetHwnd, visible })
  })
  t.mock.method(bridge, 'overlaySetBounds', async () => true)
  t.mock.method(bridge, 'embedSetBounds', async () => true)
  t.mock.method(bridge, 'overlayDetach', async () => true)
  t.mock.method(bridge, 'detachWindow', async () => true)
  t.mock.method(bridge, 'thumbUnbind', async () => {})
  embedManager.attach(win as unknown as Parameters<typeof embedManager.attach>[0])
  thumbnailManager.attach(win as unknown as Parameters<typeof thumbnailManager.attach>[0])
  t.after(() => {
    embedManager.dispose()
    thumbnailManager.dispose()
  })
  return { win, calls, lost }
}

test('应用内浮层打开：浮层降级（退出置顶、压到主窗口之下）；关闭后恢复置顶', async (t) => {
  const { calls } = preview(t, { kind: 'overlay' })
  assert.equal(await embedManager.embed(session, rect), true)
  assert.deepEqual(calls.raise, [{ targetHwnd: 123, topmost: true }], '嵌入后浮层置顶')
  calls.raise.length = 0
  calls.demote.length = 0

  await embedManager.setAppOverlay(true)
  assert.deepEqual(calls.demote, [{ targetHwnd: 123, parentHwnd: 321 }], '必须压到主窗口之下')
  assert.equal(calls.raise.length, 0, '应用内浮层打开期间不得再置顶')

  await embedManager.setAppOverlay(false)
  assert.equal(calls.demote.length, 1, '关闭时不重复降级')
  assert.deepEqual(calls.raise, [{ targetHwnd: 123, topmost: true }], '关闭后浮层恢复置顶')
})

test('应用内浮层打开期间：聚焦 / 失焦 / 移动 / 最小化都不会把浮层重新置顶', async (t) => {
  const { win, calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  calls.raise.length = 0
  calls.demote.length = 0

  win.emit('focus')
  win.emit('move')
  win.emit('blur')
  await flush()
  await flush()
  assert.equal(calls.raise.length, 0, '降级期间任何焦点变化都不能重新置顶')
  assert.ok(calls.demote.length >= 1, '降级状态必须被反复确认')
})

test('子窗口嵌入：应用内浮层打开时临时隐藏，关闭后按渲染层期望恢复', async (t) => {
  const { calls } = preview(t, { kind: 'child' })
  await embedManager.embed(session, rect)
  calls.visible.length = 0

  await embedManager.setAppOverlay(true)
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: false }], '子窗口必须让位')
  calls.visible.length = 0

  await embedManager.setAppOverlay(false)
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: true }], '关闭后恢复显示')
})

test('降级不可用（旧桥）：退化成临时隐藏，恢复后重新显示', async (t) => {
  const { calls } = preview(t, { kind: 'overlay', demoteOk: false })
  await embedManager.embed(session, rect)
  calls.visible.length = 0

  await embedManager.setAppOverlay(true)
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: false }], '降级失败必须隐藏')
  calls.visible.length = 0

  await embedManager.setAppOverlay(false)
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: true }], '恢复后重新显示')
})

test('最小化与应用内浮层叠加：浮层关闭后仍保持隐藏，直到主窗口还原', async (t) => {
  const { win, calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  win.emit('minimize')
  await flush()
  calls.visible.length = 0

  await embedManager.setAppOverlay(true)
  await embedManager.setAppOverlay(false)
  assert.deepEqual(calls.visible, [], '主窗口仍最小化时不得显示浮层')

  win.emit('restore')
  await flush()
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: true }])
})

test('切换会话与应用内浮层叠加：只恢复渲染层仍期望显示的会话', async (t) => {
  const { calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setVisible(session.id, false)
  calls.visible.length = 0

  await embedManager.setAppOverlay(true)
  await embedManager.setAppOverlay(false)
  assert.deepEqual(calls.visible, [], '切走的会话不能被浮层开关重新显示')

  await embedManager.setVisible(session.id, true)
  assert.deepEqual(calls.visible, [{ targetHwnd: 123, visible: true }])
})

test('停止会话：解除嵌入后不再有降级 / 恢复调用', async (t) => {
  const { calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  await embedManager.detach(session.id)
  calls.demote.length = 0
  calls.raise.length = 0

  await embedManager.setAppOverlay(false)
  assert.equal(calls.demote.length, 0)
  assert.equal(calls.raise.length, 0)
})

test('应用内浮层开关幂等：重复通知不会重复调桥', async (t) => {
  const { calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  await embedManager.setAppOverlay(true)
  assert.equal(calls.demote.length, 1)
  await embedManager.setAppOverlay(false)
  await embedManager.setAppOverlay(false)
  assert.equal(calls.raise.length, 2, '关闭后只有一次恢复置顶')
})

test('应用内浮层打开期间：健康检查不得把降级当成「目标应用解除嵌入」', async (t) => {
  const { calls, lost } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  assert.equal(calls.demote.length, 1)

  // 健康检查每 2 秒跑一次：降级期间 owner 为 0，不能因此判定嵌入丢失
  t.mock.timers.tick(2500)
  await flush()
  await flush()
  assert.equal(embedManager.isEmbedded(session.id), true, '降级期间绑定不能被健康检查丢掉')
  assert.deepEqual(lost, [], '不能广播嵌入丢失')

  const raisedBefore = calls.raise.length
  await embedManager.setAppOverlay(false)
  assert.equal(embedManager.isEmbedded(session.id), true)
  assert.ok(calls.raise.length > raisedBefore, '关闭浮层后必须重新置顶')
})

test('dispose 之后应用内浮层状态复位，新绑定不会被误降级', async (t) => {
  const { win, calls } = preview(t, { kind: 'overlay' })
  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  assert.equal(calls.demote.length, 1)

  // 模拟主进程重启：dispose 之后重新挂载主窗口
  embedManager.dispose()
  embedManager.attach(win as unknown as Parameters<typeof embedManager.attach>[0])
  calls.demote.length = 0
  calls.raise.length = 0

  await embedManager.embed(session, rect)
  assert.deepEqual(calls.demote, [], '新实例不应继承旧的降级状态')
  assert.deepEqual(calls.raise, [{ targetHwnd: 123, topmost: true }])
})

test('应用内浮层打开期间：update 只缓存新矩形，不触发 SetBounds / 重新显示；关闭后补同步', async (t) => {
  const { calls } = preview(t, { kind: 'overlay' })
  const boundsCalls: Array<{ x: number; y: number; width: number; height: number }> = []
  t.mock.method(bridge, 'overlaySetBounds', async (p: { x: number; y: number; width: number; height: number }) => {
    boundsCalls.push({ x: p.x, y: p.y, width: p.width, height: p.height })
    return true
  })

  await embedManager.embed(session, rect)
  await embedManager.setAppOverlay(true)
  boundsCalls.length = 0
  calls.visible.length = 0
  calls.raise.length = 0

  const nextRect = { ...rect, x: 40, y: 50, width: 500, height: 360 }
  assert.equal(await embedManager.update(session, nextRect), true)
  assert.equal(boundsCalls.length, 0, '设置页打开期间不得调用 overlaySetBounds')
  assert.equal(calls.visible.length, 0, '设置页打开期间不得改变可见性')
  assert.equal(calls.raise.length, 0, '设置页打开期间不得重新置顶')

  await embedManager.setAppOverlay(false)
  assert.equal(boundsCalls.length, 1, '关闭设置页后必须补同步最新矩形')
  assert.deepEqual(boundsCalls[0], { x: 40, y: 50, width: 500, height: 360 })
})

test('切到其他应用时：blur 延时复查与 healthCheck 均严格按前台窗口取消 TOPMOST', async (t) => {
  const { win, calls } = preview(t, { kind: 'overlay' })
  let fg: number | null = 123
  t.mock.method(bridge, 'windowExists', async () => true)
  t.mock.method(bridge, 'foregroundWindow', async () => fg)

  await embedManager.embed(session, rect)
  calls.raise.length = 0

  // 模拟 blur 瞬间 Windows 尚未完成前台切换（fg 仍旧是目标窗口）
  win.emit('blur')
  await flush()
  assert.equal(calls.raise.length, 0, 'fg 仍是目标窗口时不立刻取消置顶')

  // 120ms 内 Windows 把前台切到了其他外部应用（hwnd=9999）
  fg = 9999
  t.mock.timers.tick(150)
  await flush()
  await flush()
  assert.deepEqual(
    calls.raise.slice(-1),
    [{ targetHwnd: 123, topmost: false }],
    '延时复查发现前台已切换至其他应用，必须取消 TOPMOST'
  )

  // healthCheck 时即使 win.isFocused() 仍滞后为 true，只要前台是其他应用也必须保持非置顶
  calls.raise.length = 0
  t.mock.timers.tick(1050)
  for (let i = 0; i < 6; i += 1) await flush()
  assert.deepEqual(
    calls.raise.slice(-1),
    [{ targetHwnd: 123, topmost: false }],
    '前台是其他应用时 healthCheck 不得重新置顶'
  )
})
