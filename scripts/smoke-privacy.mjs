#!/usr/bin/env node
/**
 * P2-6 实机验证：归档读取默认开启，首次仍须明确同意。
 *
 * 用法（从仓库根目录）：
 *   node scripts/smoke-privacy.mjs --port 9223 --data-dir .tmp-smoke/privacy-a --out report.json
 *
 * 脚本自己拉起真实 Electron（独立 --user-data-dir 与假的 USERPROFILE），
 * 通过 CDP 驱动渲染层，走的是 preload → IPC → 主进程的真实链路。
 *
 * 三个阶段：
 *   A 全新档案：默认偏好为开启但未表态，向导显示隐私步，读取前无任何归档数据；
 *     点「拒绝并关闭归档」后不再读取；
 *   B 用同一档案重启：仍为拒绝态，归档没有被读取，手动导入入口被拒绝；
 *   C 另一个全新档案：点「同意并开始读取」后立刻导入出历史会话。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf('--' + name)
  if (index < 0) return fallback
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : fallback
}
const port = Number(arg('port', '9223'))
const dataDir = resolve(arg('data-dir', '.tmp-smoke/privacy-profile'))
const outPath = arg('out', '')
const keepSample = args.includes('--keep-sample')

const require = createRequire(import.meta.url)
const electronPath = require(resolve('apps/desktop/node_modules/electron'))
const appPath = resolve('apps/desktop')

const steps = []
let failures = 0
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  console.log((ok ? '  [OK]   ' : '  [FAIL] ') + name + ' → ' + JSON.stringify(detail))
  if (!ok) failures += 1
}
const check = async (name, fn) => {
  try {
    record(name, true, await fn())
  } catch (error) {
    record(name, false, String(error.message ?? error))
  }
}

/** 假的用户目录：只放一份 Claude Code 会话文件，避免读本机真实 Agent 数据 */
function makeFakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'awp-smoke-home-'))
  const dir = join(home, '.claude', 'projects', 'demo')
  mkdirSync(dir, { recursive: true })
  const lines = [
    {
      type: 'user',
      sessionId: 'smoke-session-0001',
      timestamp: '2026-12-17T06:00:00.000Z',
      cwd: home,
      version: '2.0.0',
      message: { role: 'user', content: 'smoke: 验证归档读取' }
    },
    {
      type: 'assistant',
      sessionId: 'smoke-session-0001',
      timestamp: '2026-12-17T06:00:01.000Z',
      cwd: home,
      message: {
        role: 'assistant',
        model: 'claude-sonnet',
        content: [{ type: 'text', text: 'smoke: 归档已导入' }],
        usage: { input_tokens: 12, output_tokens: 8 }
      }
    }
  ]
  writeFileSync(join(dir, 'smoke-session-0001.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return home
}

const home = makeFakeHome()

function launch(profileDir, targetPort) {
  const child = spawn(
    electronPath,
    [appPath, '--user-data-dir=' + profileDir, '--remote-debugging-port=' + targetPort],
    {
      cwd: process.cwd(),
      env: { ...process.env, USERPROFILE: home },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    }
  )
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}

function kill(child) {
  if (!child || child.exitCode !== null) return
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
}

async function connect(targetPort = port) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const res = await fetch('http://127.0.0.1:' + targetPort + '/json/list')
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* 应用还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('CDP 没有就绪')
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve)
      this.ws.addEventListener('error', () => reject(new Error('CDP 连接失败')))
    })
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      const resolver = this.pending.get(message.id)
      if (!resolver) return
      this.pending.delete(message.id)
      if (message.error) resolver.reject(new Error(JSON.stringify(message.error)))
      else resolver.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    })
    if (result.exceptionDetails) {
      throw new Error(
        String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'eval failed')
          .split('\n')[0]
      )
    }
    return result.result?.value
  }
  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) {
      last = String(error.message ?? error)
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error((label ?? '等待超时') + '（最后一次：' + JSON.stringify(last) + '）')
}

const readPrivacy = (cdp) => cdp.evaluate('window.awp.settings.getArchivePrivacy()')
const clickButton = (cdp, text) =>
  cdp.evaluate(
    '(() => { const b = [...document.querySelectorAll("button")]' +
      '.find(x => x.textContent.trim() === ' + JSON.stringify(text) + ');' +
      ' if (!b) throw new Error("找不到按钮：" + ' + JSON.stringify(text) + ');' +
      ' b.click(); return true; })()'
  )

function archiveLog(profileDir) {
  const logDir = join(profileDir, 'data', 'logs')
  if (!readdirSync.length) return ''
  let text = ''
  try {
    for (const name of readdirSync(logDir)) {
      if (name.startsWith('app-')) text += readFileSync(join(logDir, name), 'utf8')
    }
  } catch {
    return ''
  }
  return text
}

let child = null
let cdp = null

async function start(profileDir = dataDir, targetPort = port) {
  child = launch(profileDir, targetPort)
  const page = await connect(targetPort)
  cdp = new Cdp(page.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Runtime.enable')
  await waitFor(async () => (await cdp.evaluate('typeof window.awp === "object"')) === true, 30000, 'preload 就绪')
}

async function stop() {
  cdp?.close()
  cdp = null
  kill(child)
  child = null
  // 等调试端口真正释放：否则下一个阶段会连到上一个实例的窗口
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch('http://127.0.0.1:' + port + '/json/list')
    } catch {
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

/* --------------------------- 阶段 A：全新档案 --------------------------- */

rmSync(dataDir, { recursive: true, force: true })
mkdirSync(dataDir, { recursive: true })
await start()

await check('A1 全新安装的默认偏好是开启，但尚未表达同意', async () => {
  const privacy = await readPrivacy(cdp)
  if (privacy.enabled !== true || privacy.decision !== 'pending') {
    throw new Error('默认偏好不对：' + JSON.stringify(privacy))
  }
  return privacy
})

await check('A2 未同意前没有任何归档会话被读取进来', async () => {
  const sessions = await cdp.evaluate('window.awp.archive.sessions().then(s => s.length)')
  if (sessions !== 0) throw new Error('未同意却已有归档会话：' + sessions)
  return { sessions }
})

await check('A3 未同意时手动导入入口被拒绝', async () => {
  try {
    await cdp.evaluate('window.awp.archive.import()')
  } catch (error) {
    const message = String(error.message ?? error)
    if (!message.includes('归档未获授权')) throw new Error('错误信息不对：' + message)
    return message.split('\n')[0]
  }
  throw new Error('未同意时手动导入竟然成功了')
})

await check('A4 首启自动弹出向导，第一步是隐私告知且文案与新默认一致', async () => {
  await waitFor(
    async () => (await cdp.evaluate('document.body.innerText')).includes('同意并开始读取'),
    20000,
    '隐私告知没有出现'
  )
  const text = await cdp.evaluate('document.body.innerText')
  const required = [
    '归档读取默认开启，首次使用需要你明确同意。',
    '在你同意前，应用不会读取第三方 Agent 的会话文件。',
    '同意并开始读取',
    '拒绝并关闭归档'
  ]
  const missing = required.filter((item) => !text.includes(item))
  if (missing.length > 0) throw new Error('告知文案缺少：' + JSON.stringify(missing))
  return required
})

await check('A5 点「拒绝并关闭归档」后写入拒绝态', async () => {
  await clickButton(cdp, '拒绝并关闭归档')
  const privacy = await waitFor(async () => {
    const value = await readPrivacy(cdp)
    return value.decision === 'declined' ? value : null
  }, 15000, '拒绝没有落盘')
  return privacy
})

await check('A6 拒绝后归档仍未被读取', async () => {
  const sessions = await cdp.evaluate('window.awp.archive.sessions().then(s => s.length)')
  if (sessions !== 0) throw new Error('拒绝后仍有归档会话：' + sessions)
  const log = archiveLog(dataDir)
  if (log.includes('导入归档会话') || log.includes('归档导入完成')) {
    throw new Error('拒绝后日志里出现了归档导入记录')
  }
  return { sessions, logHasImport: false }
})

await stop()

/* ------------------- 阶段 B：同一档案重启（拒绝后保持关闭） ------------------- */

await start()

await check('B1 重启后仍是拒绝态，不会因为默认值被重新打开', async () => {
  const privacy = await readPrivacy(cdp)
  if (privacy.decision !== 'declined' || privacy.enabled !== false) {
    throw new Error('重启后状态被改变：' + JSON.stringify(privacy))
  }
  return privacy
})

await check('B2 重启后没有读取任何第三方会话文件', async () => {
  await new Promise((r) => setTimeout(r, 3000))
  const sessions = await cdp.evaluate('window.awp.archive.sessions().then(s => s.length)')
  if (sessions !== 0) throw new Error('重启后读到了归档会话：' + sessions)
  const log = archiveLog(dataDir)
  if (log.includes('导入归档会话') || log.includes('归档导入完成')) {
    throw new Error('重启后日志里出现了归档导入记录')
  }
  return { sessions, logHasImport: false }
})

await check('B3 重启后手动导入入口仍然被拒绝', async () => {
  try {
    await cdp.evaluate('window.awp.archive.import()')
  } catch (error) {
    const message = String(error.message ?? error)
    if (!message.includes('归档未获授权')) throw new Error('错误信息不对：' + message)
    return message.split('\n')[0]
  }
  throw new Error('拒绝态下手动导入竟然成功了')
})

await stop()

/* ------------------- 阶段 C：全新档案，点同意后立即导入 ------------------- */

const dataDirC = resolve(arg('data-dir', '.tmp-smoke/privacy-profile') + '-accept')
const portC = port + 1
rmSync(dataDirC, { recursive: true, force: true })
mkdirSync(dataDirC, { recursive: true })
await start(dataDirC, portC)

await check('C1 全新档案点「同意并开始读取」后写入同意态', async () => {
  await waitFor(
    async () => (await cdp.evaluate('document.body.innerText')).includes('同意并开始读取'),
    20000,
    '隐私告知没有出现'
  )
  await clickButton(cdp, '同意并开始读取')
  const privacy = await waitFor(async () => {
    const value = await readPrivacy(cdp)
    return value.decision === 'accepted' ? value : null
  }, 15000, '同意没有落盘')
  return privacy
})

await check('C2 同意后导入出历史会话', async () => {
  const sessions = await waitFor(async () => {
    const list = await cdp.evaluate('window.awp.archive.sessions().then(s => s.length)')
    return list > 0 ? list : null
  }, 60000, '同意后没有导入到归档会话')
  const sample = await cdp.evaluate('window.awp.archive.sessions().then(s => s.map(x => ({ id: x.id, agent: x.agentId })))')
  return { sessions, sample }
})

await check('C3 同意态下启动时就会自动读取', async () => {
  const status = await cdp.evaluate('window.awp.archive.status()')
  if (!status.imported && !status.scanned) {
    throw new Error('归档状态里没有任何读取记录：' + JSON.stringify(status))
  }
  return { scanned: status.scanned, imported: status.imported }
})

await stop()
// 清理是尽力而为：Windows 上文件可能仍被占用，不能让它盖掉验收结论
const cleanup = (dir) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    console.log('  [WARN] 临时目录未清理干净（可手动删除）：' + dir + ' → ' + String(error.code ?? error))
  }
}
cleanup(dataDirC)
if (!keepSample) cleanup(home)

const report = {
  at: new Date().toISOString(),
  port,
  ports: [port, portC],
  dataDir,
  dataDirAccept: dataDirC,
  steps,
  failures
}
if (outPath) {
  writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
  console.log('▸ 报告已写入 ' + outPath)
}
console.log('')
console.log(failures === 0 ? '▸ 全部通过（' + steps.length + ' 项）' : '✗ 有 ' + failures + ' 项未通过')
if (failures > 0) process.exitCode = 1
