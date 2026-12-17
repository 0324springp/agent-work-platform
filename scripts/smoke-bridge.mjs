import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import { resolve } from 'node:path'

// 先 pnpm build:bridge，再从仓库根目录运行：
// node --import ./tests/register.mjs scripts/smoke-bridge.mjs
// 使用独立管道和自己创建的 ChildProcess 句柄，不根据对端返回的 PID 结束进程。
const pipe = '\\\\.\\pipe\\awp-smoke-' + randomUUID()
const exe = resolve('native/agent-bridge/target/release/agent-bridge.exe')
const { BridgeClient } = await import('../apps/desktop/src/main/bridge/client')
const children = []
const client = new BridgeClient({
  spawn() {
    const child = spawn(exe, ['--pipe', pipe, '--parent', String(process.pid)], { windowsHide: true })
    children.push(child)
    return child
  },
  connect: () => net.connect(pipe)
})

try {
  const before = await client.ping()
  assert.ok(before, '无法连接本次构建的桥')
  assert.equal(before.pid, children[0].pid)
  const started = performance.now()
  const statuses = []
  let timeout
  const recovery = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('30 秒内没有恢复连接')), 30_000)
    client.onStatusChange = (status) => {
      statuses.push(status)
      if (status === 'connected') resolve()
    }
  })
  try {
    assert.equal(children[0].kill('SIGKILL'), true)
    await recovery // 此前不发任何 RPC，验证是主动重连
  } finally {
    clearTimeout(timeout)
  }
  const elapsedMs = Math.round(performance.now() - started)
  assert.ok(elapsedMs <= 30_000)
  assert.ok(statuses.includes('reconnecting'))
  const after = await client.ping()
  assert.ok(after)
  assert.notEqual(after.pid, before.pid)
  assert.equal(after.pid, children.at(-1).pid)
  const state = await client.procState(process.pid)
  assert.equal(state?.alive, true)
  console.log(JSON.stringify({ before: before.pid, after: after.pid, elapsedMs, statuses,
    protocol: client.getNegotiatedProtocol(), ping: 'ok', procState: 'alive' }))
} finally {
  const exits = children.filter((child) => child.pid && child.exitCode === null && child.signalCode === null)
    .map((child) => once(child, 'exit'))
  client.shutdown()
  await Promise.all(exits)
}
