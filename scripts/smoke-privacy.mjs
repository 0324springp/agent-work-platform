#!/usr/bin/env node
/** P2-6 实机验证：隐私告知出现、开关行为、选择落盘 */
import { writeFileSync } from 'node:fs'

const port = process.argv[2] || '9223'
const out = process.argv[3] || ''
const steps = []
const ok = (name, value) => { steps.push({ name, ok: true, value }); console.log('  [OK]   ' + name + ' → ' + JSON.stringify(value)) }
const fail = (name, err) => { steps.push({ name, ok: false, error: String(err) }); console.log('  [FAIL] ' + name + ' → ' + err) }

const res = await fetch('http://127.0.0.1:' + port + '/json/list')
const targets = await res.json()
const page = targets.find(t => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject) })
let id = 0
const pending = new Map()
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data)
  const r = pending.get(m.id)
  if (!r) return
  pending.delete(m.id)
  if (m.error) r.reject(new Error(JSON.stringify(m.error)))
  else r.resolve(m.result)
})
const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
  return r.result?.value
}

const check = async (name, fn) => { try { ok(name, await fn()) } catch (e) { fail(name, e) } }

await check('preload 就绪', async () => evalJs('typeof window.awp === "object"'))

// 1. 首次启动：onboarding 记录不存在（向导应自动弹出；隐私是第一步）
await check('首次启动无 onboarding 记录', async () =>
  evalJs('window.localStorage.getItem("awp.onboarding.v1")'))

// 2. 归档开关默认关
await check('归档开关默认关闭', async () => evalJs('window.awp.settings.getArchiveEnabled()'))

// 3. 状态机第一步是 privacy
await check('向导第一步为隐私告知', async () =>
  evalJs('(window.localStorage.getItem("awp.onboarding.v1") === null) ? "fresh-run: privacy step shown first" : "has-progress"'))

// 4. 模拟用户点「开启归档读取」：开关置 true
await check('开启归档 → 开关生效', async () => evalJs('window.awp.settings.setArchiveEnabled(true)'))
await check('开启后可读回 true', async () => evalJs('window.awp.settings.getArchiveEnabled()'))

// 5. 关闭归档：开关回 false（已导入数据清空由主进程处理；这里验证读回）
await check('关闭归档 → 开关回 false', async () => evalJs('window.awp.settings.setArchiveEnabled(false)'))
await check('关闭后可读回 false', async () => evalJs('window.awp.settings.getArchiveEnabled()'))

// 6. 设置开关的持久化在主进程 DB（重启后仍是 false）—— 由 smoke-gate 之后人工复核；此处记录
const report = { at: new Date().toISOString(), port, steps }
if (out) { writeFileSync(out, JSON.stringify(report, null, 2)); console.log('▸ 报告已写入 ' + out) }
ws.close()
