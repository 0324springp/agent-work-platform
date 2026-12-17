import { test } from 'node:test'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import assert from 'node:assert/strict'
import {
  BRIDGE_PROTOCOL,
  evaluateBridgeProtocol,
  parseProtocolField,
  type BridgeStatus
} from '../packages/core/src/bridge-protocol'
import {
  RECONNECT_BACKOFF_MS,
  BridgeClient
} from '../apps/desktop/src/main/bridge/client'

import { BrowserWindow } from './electron-stub.mjs'
import { IPC } from '../packages/core/src/channels'

test('协议版本：同主版本兼容（含次版本差异）', () => {
  const same = evaluateBridgeProtocol({ major: 1, minor: 0 })
  assert.equal(same.ok, true)
  assert.deepEqual(same.protocol, { major: 1, minor: 0 })

  const newer = evaluateBridgeProtocol({ major: 1, minor: 9 })
  assert.equal(newer.ok, true, '桥侧次版本更新：兼容，客户端按方法级降级')

  const older = evaluateBridgeProtocol({ major: 1, minor: 0 })
  assert.equal(older.ok, true)
})

test('协议版本：主版本不同不兼容，报错带双方版本与原因', () => {
  const verdict = evaluateBridgeProtocol({ major: 2, minor: 0 })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.errorCode, 'protocol_mismatch')
  assert.ok(verdict.message)
  assert.match(verdict.message!, new RegExp(`v${BRIDGE_PROTOCOL.major}\\.${BRIDGE_PROTOCOL.minor}`))
  assert.match(verdict.message!, /v2\.0/)
  assert.match(verdict.message!, /不兼容/)
  assert.match(verdict.message!, /升级/)
})

test('协议版本：非法版本字段按握手失败处理，不静默通过', () => {
  const missing = evaluateBridgeProtocol({} as never)
  assert.equal(missing.ok, false)
  assert.equal(missing.errorCode, 'bad_handshake_response')

  const negative = evaluateBridgeProtocol({ major: -1, minor: 0 })
  assert.equal(negative.ok, false)
  assert.equal(negative.errorCode, 'bad_handshake_response')
})

test('协议字段解析：合法/非法边界', () => {
  assert.deepEqual(parseProtocolField({ major: 1, minor: 2 }), { major: 1, minor: 2 })
  assert.equal(parseProtocolField('x'), null)
  assert.equal(parseProtocolField({ major: 1 }), null)
  assert.equal(parseProtocolField({ major: 1.5, minor: 0 }), null)
  assert.equal(parseProtocolField(null), null)
})

test('重连退避：节奏符合设计（300/600/1200/2000，封顶 2s）', () => {
  assert.deepEqual([...RECONNECT_BACKOFF_MS], [300, 600, 1200, 2000])
  // 前四轮的纯定时等待共 4.1s，连接与握手有独立超时。
  const fullCycle = RECONNECT_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0)
  assert.ok(fullCycle <= 30_000, '一轮退避必须远小于 30s 恢复目标')
})

// ---------------- client 状态机（假 bridge，不依赖真实进程 / 管道） ----------------

interface FakeEmit { (event: string, payload?: unknown): void }

interface FakeSocketKit {
  socket: net.Socket
  written: string[]
  emit: FakeEmit
  /** 测试注入应答：write() 触发时回调（request 已 JSON 解析） */
  onRequest: ((request: { id: number; method: string; params?: Record<string, unknown> }) => void) | null
}

/** 内存假 socket：connect/destroy/data/close 全部由测试手动驱动 */
function createFakeSocket(): FakeSocketKit {
  const written: string[] = []
  const listeners = new EventEmitter()
  let destroyed = false
  const kit: FakeSocketKit = {
    socket: null as unknown as net.Socket,
    written,
    emit(event, payload) {
      listeners.emit(event, payload)
    },
    onRequest: null
  }
  const socket: Record<string, unknown> = {
    setEncoding() {},
    write(chunk: string) {
      written.push(chunk)
      const request = JSON.parse(chunk.trim()) as { id: number; method: string; params?: Record<string, unknown> }
      kit.onRequest?.(request)
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      kit.emit('close')
    },
    on: listeners.on.bind(listeners),
    once: listeners.once.bind(listeners),
    get destroyed() {
      return destroyed
    }
  }
  kit.socket = socket as unknown as net.Socket
  // 假命名管道：创建即视为连接成功（真实路径里 net.connect 会触发 'connect'）
  queueMicrotask(() => kit.emit('connect'))
  return kit
}

/** 等待条件成立（最多 maxMs 毫秒），每步 5ms */
async function waitFor(condition: () => boolean, maxMs = 500): Promise<void> {
  const deadline = Date.now() + maxMs
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.ok(condition(), '等待条件超时')
}

const COMPATIBLE_HELLO = { jsonrpc: '2.0', id: 0, result: { ok: true, protocol: { major: 1, minor: 0 } } }

function sendLine(kit: FakeSocketKit, payload: unknown): void {
  kit.emit('data', `${JSON.stringify(payload)}\n`)
}

test('假 bridge：连接先握手，版本兼容 → connected，方法正常往返', async () => {
  const kit = createFakeSocket()
  kit.onRequest = (request) => {
    if (request.method === 'hello') sendLine(kit, COMPATIBLE_HELLO)
    if (request.method === 'ping') {
      sendLine(kit, { jsonrpc: '2.0', id: request.id, result: { ok: true, version: '0.1.0', pid: 4321 } })
    }
  }
  const client = new BridgeClient({ connect: () => kit.socket })
  const statuses: BridgeStatus[] = []
  client.onStatusChange = (status) => statuses.push(status)

  const result = await client.ping()
  assert.ok(result, 'ping 必须成功')
  assert.equal(result.pid, 4321)
  assert.equal(client.getStatus(), 'connected')
  assert.deepEqual(client.getNegotiatedProtocol(), { major: 1, minor: 0 })
  assert.ok(statuses.includes('connected'), '状态必须广播 connected')
  // 握手必须发生在任何业务调用之前（written[0] 就是 hello）
  const helloLine = kit.written.find((chunk) => chunk.includes('"method":"hello"'))
  assert.ok(helloLine, '连接后必须先发 hello 握手')
  assert.equal(helloLine, kit.written[0])
  const helloRequest = JSON.parse(helloLine) as { params: { protocol: unknown } }
  assert.deepEqual(helloRequest.params.protocol, { major: BRIDGE_PROTOCOL.major, minor: BRIDGE_PROTOCOL.minor })
})

test('假 bridge：版本不兼容 → 明确报错（双方版本+原因），不进入重连循环', async () => {
  const kit = createFakeSocket()
  kit.onRequest = (request) => {
    if (request.method === 'hello') {
      sendLine(kit, {
        jsonrpc: '2.0',
        id: 0,
        result: {
          ok: false,
          code: 'protocol_mismatch',
          protocol: { major: 2, minor: 3 },
          message: 'bridge 只说 v2.x'
        }
      })
    }
  }
  const client = new BridgeClient({ connect: () => kit.socket })
  const statuses: BridgeStatus[] = []
  client.onStatusChange = (status) => statuses.push(status)

  const result = await client.ping()
  assert.equal(result, null, '握手失败时业务调用返回 null')
  assert.equal(client.getStatus(), 'unavailable')
  assert.equal(client.getNegotiatedProtocol(), null)
  const fatal = client.getFatalReason()
  assert.ok(fatal, '必须留下不可自愈原因')
  assert.match(fatal!, /v1\.0/, '报错要包含本端版本')
  assert.match(fatal!, /v2\.3/, '报错要包含对端版本')
  assert.match(fatal!, /不兼容/)
  // 桥侧给的 detail 也要透出
  assert.match(fatal!, /bridge 只说 v2\.x/)
  assert.ok(statuses.includes('unavailable'), '状态必须广播 unavailable')
  assert.equal(client.isAvailable(), false)
  assert.equal(kit.socket.destroyed, true)
  assert.equal(await client.ping(), null)
  assert.equal(kit.written.length, 1, '被拒后不能发送任何业务请求')
  // 协议级失败不进重连循环：不会安排下一轮 reconnect 定时器
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(client.getStatus(), 'unavailable')
})

test('假 bridge：握手应答非法（缺协议字段）→ 握手失败不静默', async () => {
  const kit = createFakeSocket()
  kit.onRequest = (request) => {
    if (request.method === 'hello') {
      sendLine(kit, { jsonrpc: '2.0', id: 0, result: { ok: true, version: '0.1.0' } })
    }
  }
  const client = new BridgeClient({ connect: () => kit.socket })
  const result = await client.ping()
  assert.equal(result, null)
  const fatal = client.getFatalReason()
  assert.ok(fatal)
  assert.match(fatal!, /握手失败/)
  assert.match(fatal!, /v1\.0/)
})

test('假 bridge：socket 断开（被 kill）→ 自动重连，新握手成功后恢复 connected', async () => {
  // 第一条连接：握手成功后被「杀掉」（close 事件）
  const kit1 = createFakeSocket()
  kit1.onRequest = (request) => {
    if (request.method === 'hello') sendLine(kit1, COMPATIBLE_HELLO)
    if (request.method === 'ping') sendLine(kit1, { id: request.id, result: { pid: 1234 } })
  }
  const kits: FakeSocketKit[] = [kit1]
  let connectCount = 0
  const client = new BridgeClient({
    connect: () => {
      connectCount += 1
      if (kits[connectCount - 1]) return kits[connectCount - 1].socket
      const kit = createFakeSocket()
      kit.onRequest = (request) => {
        if (request.method === 'hello') sendLine(kit, COMPATIBLE_HELLO)
      }
      kits.push(kit)
      return kit.socket
    }
  })
  const statuses: BridgeStatus[] = []
  client.onStatusChange = (status) => statuses.push(status)

  await client.ping()
  assert.equal(client.getStatus(), 'connected')

  const killedAt = performance.now()
  // 模拟 bridge 进程被 kill：底层连接直接 close（client 内部会把 socket 置 null 并触发重连）
  kit1.emit('close')
  await waitFor(() => client.getStatus() === 'reconnecting', 300)
  assert.equal(client.getStatus(), 'reconnecting')
  assert.equal(client.getReconnectAttempt(), 1, '重连轮次从 1 开始')

  // 退避（首轮 300ms）后重连：第二轮握手成功 → 回到 connected
  await waitFor(() => client.getStatus() === 'connected', 3000)
  assert.ok(performance.now() - killedAt <= 30_000)
  assert.equal(connectCount, 2, '重连必须建立第二条连接')
  assert.deepEqual(kits[1]!.written.map((raw) => JSON.parse(raw).method), ['hello'])
  assert.equal(client.getReconnectAttempt(), 0, '恢复成功后轮次清零')
  assert.ok(statuses.includes('reconnecting') && statuses.includes('connected'))
  // 恢复后业务调用直接可用（无需重启应用 / 无需人工干预）
  kits[1]!.onRequest = (request) => {
    if (request.method === 'ping') {
      sendLine(kits[1]!, { jsonrpc: '2.0', id: request.id, result: { ok: true, version: '0.1.0', pid: 9999 } })
    }
  }
  const revived = await client.ping()
  assert.ok(revived, '恢复后 ping 必须成功')
  assert.equal(revived.pid, 9999)
})

test('假 bridge：首连找不到管道则冷却，退避节奏递增且封顶（不忙等）', async () => {
  // 连不存在的管道：net.connect 会触发 'error'（ENOENT），完全走真实的失败路径
  const bogusPipe = process.platform === 'win32'
    ? '\\\\.\\pipe\\awp-test-no-such-bridge'
    : '/tmp/awp-test-no-such-bridge.sock'
  const client = new BridgeClient({ connect: () => net.connect(bogusPipe) })
  await client.ping()
  assert.equal(client.getStatus(), 'unavailable', '找不到 bridge → 降级冷却')
  // 冷却期内 ensureStarted 直接 false；冷却 30s 过长，这里用 resetUnavailable 手动推进
  client.resetUnavailable()
  assert.equal(client.isUnavailable(), false)
  client.shutdown()
  assert.deepEqual([...RECONNECT_BACKOFF_MS], [300, 600, 1200, 2000])
  const cycle = RECONNECT_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0)
  assert.ok(cycle <= 30_000, '完整退避周期 4.1s 远小于 30s 恢复目标')
})

test('假 bridge：shutdown 后不再重连（应用退出不忙转）', async () => {
  const kit = createFakeSocket()
  kit.onRequest = (request) => {
    if (request.method === 'hello') sendLine(kit, COMPATIBLE_HELLO)
    if (request.method === 'ping') sendLine(kit, { id: request.id, result: { pid: 555 } })
  }
  let connectCount = 0
  const client = new BridgeClient({
    connect: () => {
      connectCount += 1
      return kit.socket
    }
  })
  await client.ping()
  assert.equal(client.getStatus(), 'connected')
  client.shutdown()
  kit.emit('close')
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(connectCount, 1, 'shutdown 后 close 不得触发重连')
  assert.notEqual(client.getStatus(), 'reconnecting')
})

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

function respondingSocket(pid = 42): FakeSocketKit {
  const kit = createFakeSocket()
  kit.onRequest = ({ method, id }) => {
    if (method === 'hello') sendLine(kit, COMPATIBLE_HELLO)
    if (method === 'ping') sendLine(kit, { id, result: { pid, version: '0.1.0' } })
    if (method === 'proc.state') sendLine(kit, { id, result: { alive: true } })
  }
  return kit
}

test('并发调用共用连接，半包 hello 完成前不放行业务', async (t) => {
  const kit = respondingSocket()
  let connects = 0
  const client = new BridgeClient({ connect: () => { connects++; return kit.socket } })
  t.after(() => client.shutdown())
  const normal = kit.onRequest!
  kit.onRequest = (req) => { if (req.method !== 'hello') normal(req) }
  const waiting = Promise.all([client.ping(), client.procState(42)])
  await flush()
  kit.emit('data', '{"jsonrpc":"2.0","id":0,')
  await flush()
  assert.equal(client.isAvailable(), false)
  assert.equal(client.getStatus(), 'connecting')
  assert.deepEqual(kit.written.map((raw) => JSON.parse(raw).method), ['hello'])
  kit.emit('data', '"result":{"ok":true,"protocol":{"major":1,"minor":8}}}\n')
  const [ping, state] = await waiting
  assert.equal(connects, 1)
  assert.equal(ping?.pid, 42)
  assert.equal(state?.alive, true)
  assert.deepEqual(client.getNegotiatedProtocol(), { major: 1, minor: 8 })
})

test('旧桥、假成功、错误 ID 和非法 minor 全部拒绝，不静默降级或循环重试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const minor of [undefined, -1, null, '1', 0.5, 0x1_0000_0000]) {
    assert.equal(evaluateBridgeProtocol({ major: 1, minor }).ok, false)
  }
  for (const [reply, reason] of [
    [{ jsonrpc: '2.0', id: 0, error: { message: '未知方法: hello' } }, /未知方法: hello/],
    [{ ...COMPATIBLE_HELLO, id: 9 }, /应答格式错误/],
    [{ ...COMPATIBLE_HELLO, result: { ok: true, protocol: { major: 2, minor: 7 } } }, /v2\.7。主版本不同/],
    [{ ...COMPATIBLE_HELLO, result: { ok: true, protocol: { major: 1 } } }, /未提供有效协议版本/],
    [{ ...COMPATIBLE_HELLO, error: { message: '拒绝' } }, /拒绝/]
  ] as const) {
    const kit = createFakeSocket()
    kit.onRequest = () => sendLine(kit, reply)
    let connects = 0
    const client = new BridgeClient({ connect: () => { connects++; return kit.socket } })
    assert.equal(await client.ping(), null)
    t.mock.timers.tick(60_000)
    await flush()
    assert.equal(await client.procState(1), null)
    assert.equal(client.getStatus(), 'unavailable')
    assert.match(client.getStatusEvent()!.message, /桥接不可用.*v1\.0/)
    assert.match(client.getFatalReason()!, reason)
    assert.equal(connects, 1)
    assert.equal(kit.written.length, 1)
    client.shutdown()
  }
})

test('socket 已销毁但 close 尚未送达时不能带着旧协议抢跑重连', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets: FakeSocketKit[] = []
  const client = new BridgeClient({ connect() {
    const kit = respondingSocket()
    sockets.push(kit)
    return kit.socket
  } })
  t.after(() => client.shutdown())
  assert.ok(await client.ping())
  Object.defineProperty(sockets[0]!.socket, 'destroyed', { value: true })
  assert.equal(await client.procState(42), null)
  assert.equal(client.getNegotiatedProtocol(), null)
  assert.equal(client.getStatus(), 'reconnecting')
  sockets[0]!.emit('close')
  t.mock.timers.tick(299)
  assert.equal(sockets.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(sockets.length, 2)
  assert.equal(client.getStatus(), 'connected')
  assert.deepEqual(sockets[1]!.written.map((raw) => JSON.parse(raw).method), ['hello'])
})

test('实际退避定时器逐毫秒检查 300/600/1200/2000/2000，业务调用不能抢跑', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets: FakeSocketKit[] = []
  const client = new BridgeClient({ connect() {
    const kit = respondingSocket()
    sockets.push(kit)
    if (sockets.length > 1 && sockets.length < 6) {
      kit.onRequest = () => kit.emit('error', new Error('断线'))
    }
    return kit.socket
  } })
  t.after(() => client.shutdown())
  assert.ok(await client.ping())
  sockets[0]!.emit('close')
  const delays = [300, 600, 1200, 2000, 2000]
  for (const [i, delay] of delays.entries()) {
    assert.equal(client.getStatus(), 'reconnecting')
    assert.equal(client.getStatusEvent()?.attempt, i + 1)
    t.mock.timers.tick(delay - 1)
    assert.equal(await client.ping(), null)
    assert.equal(sockets.length, i + 1)
    t.mock.timers.tick(1)
    await flush()
    assert.equal(sockets.length, i + 2)
  }
  assert.equal(client.getReconnectAttempt(), 0)
  assert.equal((await client.ping())?.pid, 42)
  sockets.at(-1)!.emit('close')
  assert.equal(client.getReconnectAttempt(), 1)
  client.shutdown()
  t.mock.timers.tick(30_000)
  await flush()
  assert.equal(sockets.length, 6)
})

test('进程被 kill 后自动换进程，旧请求失败且不重放，迟到的 close/data 不影响新连接', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const children: ChildProcess[] = []
  const sockets: FakeSocketKit[] = []
  const broadcasts: Array<{ channel: string; event: { bridge: { status: string } } }> = []
  t.mock.method(BrowserWindow, 'getAllWindows', () => [{
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, event: { bridge: { status: string } }) => broadcasts.push({ channel, event })
    }
  }])
  const client = new BridgeClient({
    spawn() {
      const child = Object.assign(new EventEmitter(), { kill: () => true }) as ChildProcess
      children.push(child)
      return child
    },
    connect() {
      const kit = respondingSocket(children.length)
      sockets.push(kit)
      return kit.socket
    }
  })
  t.after(() => client.shutdown())
  assert.equal((await client.ping())?.pid, 1)
  const inFlight = assert.rejects(client.procLaunch({ exe: 'test', args: [] }), /退出/)
  await flush()
  sockets[0]!.emit('data', '{"id":')
  children[0]!.emit('exit', null, 'SIGKILL')
  await inFlight
  assert.equal(client.getNegotiatedProtocol(), null)
  assert.equal(client.getStatus(), 'reconnecting')
  t.mock.timers.tick(300)
  await flush()
  assert.equal(client.getStatus(), 'connected')
  assert.equal(children.length, 2)
  assert.equal(sockets.length, 2)
  assert.deepEqual(sockets[1]!.written.map((line) => JSON.parse(line).method), ['hello'])
  sockets[0]!.emit('close')
  sockets[0]!.emit('data', '0,"error":{}}\n')
  children[0]!.emit('error', new Error('旧子进程的迟到事件'))
  assert.equal((await client.ping())?.pid, 2)
  assert.deepEqual(await client.procState(2), { alive: true })
  assert.deepEqual(broadcasts.map(({ event }) => event.bridge.status),
    ['connecting', 'connected', 'reconnecting', 'connected'])
  assert.ok(broadcasts.every(({ channel }) => channel === IPC.evtEmbedHint))
  sockets[1]!.emit('close')
  t.mock.timers.tick(300)
  await flush()
  assert.equal(children.length, 2, '仅管道断开时不杀掉持有 Job 的桥')
  assert.equal(sockets.length, 3)
})

test('重连时 hello 无应答有超时，下一轮握手拒绝则停止退避', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets: FakeSocketKit[] = []
  const client = new BridgeClient({ connect() {
    const kit = respondingSocket()
    sockets.push(kit)
    if (sockets.length === 2) kit.onRequest = null
    if (sockets.length === 3) kit.onRequest = () => sendLine(kit, {
      ...COMPATIBLE_HELLO, result: { ok: false, code: 'protocol_mismatch', protocol: { major: 3, minor: 2 } }
    })
    return kit.socket
  } })
  t.after(() => client.shutdown())
  assert.ok(await client.ping())
  sockets[0]!.emit('close')
  t.mock.timers.tick(300)
  await flush()
  t.mock.timers.tick(1499)
  assert.equal(client.getStatus(), 'reconnecting')
  assert.equal(sockets[1]!.socket.destroyed, false)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(sockets[1]!.socket.destroyed, true)
  assert.equal(client.getReconnectAttempt(), 2)
  t.mock.timers.tick(600)
  await flush()
  assert.equal(client.getStatus(), 'unavailable')
  assert.match(client.getFatalReason()!, /v1\.0.*v3\.2.*主版本不同/)
  t.mock.timers.tick(60_000)
  await flush()
  assert.equal(sockets.length, 3)
})

test('握手中退出立刻结束等待，迟到的 hello 不得复活连接', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const kit = createFakeSocket()
  const client = new BridgeClient({ connect: () => kit.socket })
  const pending = client.ping()
  await flush()
  client.shutdown()
  sendLine(kit, COMPATIBLE_HELLO)
  t.mock.timers.tick(30_000)
  assert.equal(await pending, null)
  assert.equal(await client.ping(), null)
  assert.equal(client.isAvailable(), false)
  assert.equal(client.getStatus(), 'unavailable')
  assert.equal(kit.written.length, 1)
})
