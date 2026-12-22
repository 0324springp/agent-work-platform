#!/usr/bin/env node
/**
 * 实机验收：ChatGPT GUI（Microsoft Store / MSIX 包形态）能否真正拉起与接管。
 *
 * 用法（从仓库根目录）：
 *   pnpm build
 *   node scripts/smoke-chatgpt-gui.mjs --port 9231 --out report.json
 *
 * 脚本自己拉起真实 Electron（独立 --user-data-dir 与独立 bridge 管道），
 * 通过 CDP 驱动渲染层，走的是 preload → IPC → 主进程 → agent-bridge 的真实链路。
 *
 * 三个阶段：
 *   A 探测：ChatGPT GUI 的 resolvedPath 必须是包目录里的真实 exe，不能是 0 字节别名；
 *   B 启动：点开后真的拉起 ChatGPT 窗口，拿到真实 pid / hwnd / 标题；停止会话要收掉进程；
 *   C 接管：用户先手动打开 ChatGPT，应用要接管已运行窗口，且停止会话不误杀用户进程。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf('--' + name)
  if (index < 0) return fallback
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : fallback
}
const port = Number(arg('port', '9231'))
const dataDir = resolve(arg('data-dir', '.tmp-smoke/chatgpt-profile'))
const outPath = arg('out', '')
const agentId = arg('agent', 'chatgpt-gui')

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 本机 ChatGPT 的窗口（进程存在且主窗口标题已出现） */
function chatGptWindow() {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-Process ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 1 Id,MainWindowTitle | ConvertTo-Json -Compress"
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  const text = (result.stdout ?? '').trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && parsed.Id ? parsed : null
  } catch {
    return null
  }
}

/** 本机 ChatGPT 进程（Store 包里的真实 exe） */
function chatGptProcesses() {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='ChatGPT.exe'\" | Select-Object ProcessId,ParentProcessId,ExecutablePath | ConvertTo-Json -Compress"
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  const text = (result.stdout ?? '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

function killChatGpt() {
  for (const item of chatGptProcesses()) {
    spawnSync('taskkill', ['/PID', String(item.ProcessId), '/T', '/F'], { stdio: 'ignore' })
  }
}

/** 用包激活启动 ChatGPT（用户手动打开的等价动作） */
function activatePackage(aumid) {
  const child = spawn('explorer.exe', ['shell:AppsFolder\\' + aumid], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  })
  child.unref()
}

function launch(profileDir, targetPort) {
  const child = spawn(
    electronPath,
    [appPath, '--user-data-dir=' + profileDir, '--remote-debugging-port=' + targetPort],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        // 独立管道：避免和用户正在运行的 AWP 实例抢同一个 agent-bridge
        AWP_BRIDGE_PIPE: '\\\\.\\pipe\\awp-smoke-chatgpt-' + Date.now()
      },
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
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const res = await fetch('http://127.0.0.1:' + targetPort + '/json/list')
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* 应用还没起来 */
    }
    await sleep(500)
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
    await sleep(400)
  }
  throw new Error((label ?? '等待超时') + '（最后一次：' + JSON.stringify(last) + '）')
}

const js = (value) => JSON.stringify(value)

async function main() {
  rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  console.log('▸ 拉起真实 Electron（profile: ' + dataDir + '）')
  const child = launch(dataDir, port)
  let cdp
  try {
    const target = await connect(port)
    cdp = new Cdp(target.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Runtime.enable')

    console.log('')
    console.log('▸ 阶段 A：探测结果')
    const agent = await check('agents.list 里的 ChatGPT GUI 探测结果', async () => {
      const list = await cdp.evaluate('window.awp.agents.list()')
      const found = (list ?? []).find((item) => item.id === 'chatgpt-gui')
      if (!found) throw new Error('清单里没有 chatgpt-gui')
      return {
        available: found.available,
        detectedVia: found.detectedVia,
        resolvedPath: found.resolvedPath,
        resolvedVersion: found.resolvedVersion,
        note: found.note
      }
    })
    const detail = steps[steps.length - 1].detail ?? {}
    await check('resolvedPath 指向包目录里的真实 exe，不是 0 字节别名', async () => {
      const path = detail.resolvedPath ?? ''
      if (!path) throw new Error('resolvedPath 为空：GUI 会话无法启动')
      if (path.includes('WindowsApps') && path.endsWith('ChatGPT.exe')) {
        return { resolvedPath: path }
      }
      throw new Error('resolvedPath 不是包内真实 exe：' + path)
    })
    await check('探测说明如实标注包形态', async () => {
      const note = detail.note ?? ''
      if (!note.includes('Microsoft Store 包')) throw new Error('说明里没有标出包形态：' + note)
      return { note }
    })

    const workspace = await cdp.evaluate(
      'window.awp.workspaces.create({ path: ' + js(process.cwd()) + ' }).then(w => w.id)'
    )

    console.log('')
    console.log('▸ 阶段 B：启动路径（应用拉起 ChatGPT）')
    killChatGpt()
    await sleep(2000)
    await check('新建并启动 ChatGPT GUI 会话', async () => {
      const sessionId = await cdp.evaluate(
        'window.awp.sessions.create({ agentId: ' +
          js(agentId) +
          ', workspaceId: ' +
          js(workspace) +
          ' }).then(s => s.id)'
      )
      await cdp.evaluate(
        'window.awp.sessions.start({ sessionId: ' + js(sessionId) + ', cols: 120, rows: 32 })'
      )
      const live = await waitFor(
        async () => {
          const session = await cdp.evaluate(
            'window.awp.sessions.get(' + js(sessionId) + ')'
          )
          return session && session.hwnd ? session : null
        },
        45000,
        '等待 ChatGPT 窗口句柄超时'
      )
      return {
        sessionId,
        status: live.status,
        pid: live.pid,
        hwnd: live.hwnd,
        windowTitle: live.windowTitle
      }
    })
    const started = steps[steps.length - 1].detail ?? {}
    await check('拿到真实 pid / hwnd / 窗口标题', async () => {
      if (!started.pid) throw new Error('没有 pid')
      if (!started.hwnd) throw new Error('没有 hwnd')
      if (!String(started.windowTitle ?? '').includes('ChatGPT')) {
        throw new Error('窗口标题不对：' + started.windowTitle)
      }
      const procs = chatGptProcesses()
      const match = procs.find((item) => item.ProcessId === started.pid)
      if (!match) throw new Error('pid 不在 ChatGPT 进程表里：' + JSON.stringify(procs))
      return { pid: started.pid, hwnd: started.hwnd, title: started.windowTitle, exe: match.ExecutablePath }
    })
    await check('停止会话会收掉自己拉起的 ChatGPT', async () => {
      await cdp.evaluate('window.awp.sessions.stop(' + js(started.sessionId) + ')')
      await sleep(4000)
      const alive = chatGptProcesses().filter((item) => item.ProcessId === started.pid)
      if (alive.length) throw new Error('进程还活着：' + JSON.stringify(alive))
      return { stopped: true, remaining: chatGptProcesses().length }
    })

    console.log('')
    console.log('▸ 阶段 C：接管路径（用户先手动打开 ChatGPT）')
    const aumid = await cdp.evaluate(
      'window.awp.agents.list().then(list => { const a = list.find(x => x.id === ' +
        js(agentId) +
        '); return a && a.msixTarget ? a.msixTarget.aumid : null })'
    )
    await check('拿到包激活用 AUMID', async () => {
      if (!aumid) throw new Error('没解析出 AUMID')
      return { aumid }
    })
    killChatGpt()
    await sleep(2000)
    activatePackage(aumid)
    // 等窗口真的出来（进程先起、窗口后建；窗口没出来时产品只能新起一个实例）
    const manualWindow = await waitFor(
      async () => chatGptWindow(),
      60000,
      '手动启动 ChatGPT 的窗口超时'
    )
    const manual = await waitFor(
      async () => {
        const procs = chatGptProcesses().filter((item) => item.ExecutablePath?.includes('WindowsApps'))
        return procs.length ? procs[0] : null
      },
      15000,
      '手动启动 ChatGPT 超时'
    )
    await check('用户手动打开的 ChatGPT 已在运行', async () => ({
      pid: manual.ProcessId,
      windowTitle: manualWindow.MainWindowTitle
    }))
    await check('应用接管已运行的 ChatGPT 窗口', async () => {
      const sessionId = await cdp.evaluate(
        'window.awp.sessions.create({ agentId: ' +
          js(agentId) +
          ', workspaceId: ' +
          js(workspace) +
          ' }).then(s => s.id)'
      )
      await cdp.evaluate(
        'window.awp.sessions.start({ sessionId: ' + js(sessionId) + ', cols: 120, rows: 32 })'
      )
      const live = await waitFor(
        async () => {
          const session = await cdp.evaluate(
            'window.awp.sessions.get(' + js(sessionId) + ')'
          )
          return session && session.hwnd ? session : null
        },
        30000,
        '等待接管窗口超时'
      )
      if (live.pid !== manual.ProcessId) {
        throw new Error(
          '接管的不是用户手动开的进程：pid ' + live.pid + ' vs ' + manual.ProcessId
        )
      }
      return {
        sessionId,
        status: live.status,
        pid: live.pid,
        hwnd: live.hwnd,
        windowTitle: live.windowTitle
      }
    })
    const adopted = steps[steps.length - 1].detail ?? {}
    await check('停止接管的会话不会误杀用户自己开的 ChatGPT', async () => {
      await cdp.evaluate('window.awp.sessions.stop(' + js(adopted.sessionId) + ')')
      await sleep(3000)
      const alive = chatGptProcesses().filter((item) => item.ProcessId === manual.ProcessId)
      if (!alive.length) throw new Error('用户的 ChatGPT 被误杀了')
      return { stillAlive: true, pid: manual.ProcessId }
    })
    killChatGpt()

    const report = {
      at: new Date().toISOString(),
      agent: detail,
      started,
      adopted,
      steps
    }
    if (outPath) {
      writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
      console.log('▸ 报告已写入 ' + outPath)
    }
  } finally {
    cdp?.close()
    kill(child)
    killChatGpt()
  }
  console.log('')
  console.log(failures === 0 ? '✓ 全部通过' : '✗ 有 ' + failures + ' 项失败')
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((error) => {
  console.error('✗ ' + String(error.message ?? error))
  process.exitCode = 1
})
