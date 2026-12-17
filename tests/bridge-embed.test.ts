import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { SessionRecord } from '../packages/core/src/types'
import { IPC } from '../packages/core/src/channels'
import { bridge } from '../apps/desktop/src/main/bridge/client'
import { embedManager } from '../apps/desktop/src/main/window/embed'
import { thumbnailManager } from '../apps/desktop/src/main/window/thumbnail'
import { BrowserWindow } from './electron-stub.mjs'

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

function preview(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(321n)
  const lost: string[] = []
  const win = Object.assign(new EventEmitter(), {
    getNativeWindowHandle: () => handle,
    isDestroyed: () => false,
    isFocused: () => true,
    isMinimized: () => false,
    getBounds: () => rect,
    webContents: {
      send(channel: string, payload: { sessionId: string; reason: string }) {
        if (channel === IPC.evtEmbedLost && payload.sessionId === session.id) lost.push(payload.reason)
      },
      focus() {}
    }
  })
  t.mock.method(BrowserWindow, 'getAllWindows', () => [win])
  t.mock.method(bridge, 'isAvailable', () => true)
  t.mock.method(bridge, 'windowClientSize', async () => ({ width: 1280, height: 800 }))
  t.mock.method(bridge, 'overlayRaise', async () => true)
  t.mock.method(bridge, 'detachWindow', async () => true)
  t.mock.method(bridge, 'overlayDetach', async () => true)
  t.mock.method(bridge, 'thumbUnbind', async () => {})
  const child = t.mock.method(bridge, 'embedWindow', async () => state)
  const overlay = t.mock.method(bridge, 'overlayAttach', async () => state)
  const restore = t.mock.method(bridge, 'restoreEmbed', async () => true)
  const restoreOverlay = t.mock.method(bridge, 'overlayRestore', async () => true)
  embedManager.attach(win as unknown as Parameters<typeof embedManager.attach>[0])
  thumbnailManager.attach(win as unknown as Parameters<typeof thumbnailManager.attach>[0])
  t.after(() => {
    embedManager.dispose()
    thumbnailManager.dispose()
  })
  return { child, overlay, restore, restoreOverlay, lost }
}

for (const kind of ['child', 'overlay']) {
  test('桥接重连不自动恢复 ' + kind + '，滞后 resize 与定时检查不能触发嵌入', async (t) => {
    const { child, overlay, restore, restoreOverlay, lost } = preview(t)
    t.mock.method(bridge, 'windowInfo', async () => ({
      exists: true, pid: 456, parent: 321, exstyle: kind === 'child' ? 0 : 0x0020_0000
    }))
    const attached = kind === 'child' ? child : overlay
    assert.equal(await embedManager.embed(session, rect), true)
    assert.equal(attached.mock.callCount(), 1)
    embedManager.onBridgeStatus('reconnecting')
    embedManager.onBridgeStatus('reconnecting')
    assert.equal(embedManager.isEmbedded(session.id), false)
    assert.deepEqual(lost, ['bridge-unavailable'])
    embedManager.onBridgeStatus('connected')
    t.mock.timers.tick(5000)
    await flush()
    assert.equal(await embedManager.update(session, rect), false)
    assert.equal(child.mock.callCount() + overlay.mock.callCount(), 1)
    assert.equal((kind === 'child' ? restore : restoreOverlay).mock.callCount(), 1)
    assert.equal(embedManager.isEmbedded(session.id), false)
    assert.equal(await embedManager.embed(session, rect), true, '新的显式点击仍能嵌入')
    assert.equal(attached.mock.callCount(), 2)
  })
}

test('握手恢复后不操作已被其他进程复用的 HWND', async (t) => {
  const { child, restore } = preview(t)
  let pid = 456
  t.mock.method(bridge, 'windowInfo', async () => ({ exists: true, pid, parent: 321 }))
  assert.equal(await embedManager.embed(session, rect), true)
  embedManager.onBridgeStatus('reconnecting')
  pid = 789
  embedManager.onBridgeStatus('connected')
  await flush()
  assert.equal(restore.mock.callCount(), 0)
  assert.equal(child.mock.callCount(), 1)
  assert.equal(embedManager.isEmbedded(session.id), false)
})

test('断线前仍在等待的窗口查询不能越过新握手创建嵌入', async (t) => {
  const { child, overlay, lost } = preview(t)
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => { finish = resolve })
  t.mock.method(bridge, 'windowInfo', async () => {
    await waiting
    return { exists: true, pid: 456 }
  })
  const task = embedManager.embed(session, rect)
  await flush()
  embedManager.onBridgeStatus('reconnecting')
  embedManager.onBridgeStatus('connected')
  finish()
  assert.equal(await task, false)
  assert.deepEqual(lost, ['bridge-unavailable'])
  assert.equal(child.mock.callCount() + overlay.mock.callCount(), 0)
  assert.equal(embedManager.isEmbedded(session.id), false)
})

test('已执行嵌入但回包丢失，只用请求前的窗口快照还原桌面', async (t) => {
  const { child, restore, lost } = preview(t)
  let parent = 0
  t.mock.method(bridge, 'windowInfo', async () => ({
    exists: true, pid: 456, parent, style: 1, exstyle: 2, rect: state.rect
  }))
  child.mock.mockImplementation(async () => {
    parent = 321
    embedManager.onBridgeStatus('reconnecting')
    throw new Error('回包丢失')
  })
  await assert.rejects(embedManager.embed(session, rect), /回包丢失/)
  assert.deepEqual(lost, ['bridge-unavailable'])
  embedManager.onBridgeStatus('connected')
  await flush()
  assert.equal(restore.mock.callCount(), 1)
  assert.deepEqual(restore.mock.calls[0]!.arguments[0], {
    targetHwnd: 123, originalParent: 0, style: 1, exstyle: 2, ...state.rect
  })
  assert.equal(child.mock.callCount(), 1)
  assert.equal(embedManager.isEmbedded(session.id), false)
})

test('断线时在途的缩略图更新不能把旧 ID 重新标成可用', async (t) => {
  preview(t)
  t.mock.method(bridge, 'thumbBind', async () => 15)
  t.mock.method(bridge, 'thumbUpdate', async () => {
    thumbnailManager.invalidate()
    return true
  })
  assert.equal(await thumbnailManager.bind(session, rect), 15)
  assert.equal(await thumbnailManager.update(session, rect), false)
})

test('L2 缩略图失效后只绑定新 ID，不更新旧桥的 ID', async (t) => {
  preview(t)
  let next = 10
  t.mock.method(bridge, 'thumbBind', async () => ++next)
  const updates: number[] = []
  t.mock.method(bridge, 'thumbUpdate', async ({ id }: { id: number }) => {
    updates.push(id)
    return true
  })
  assert.equal(await thumbnailManager.bind(session, rect), 11)
  thumbnailManager.invalidate()
  assert.equal(await thumbnailManager.update(session, rect), true)
  assert.equal(await thumbnailManager.update(session, rect), true)
  assert.equal(next, 12)
  assert.deepEqual(updates, [12])
})
