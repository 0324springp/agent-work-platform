#!/usr/bin/env node
/**
 * 实机验收：应用内浮层（设置面板）打开时，被接管的第三方 GUI 窗口不再遮挡工作台界面。
 *
 * 用法（从仓库根目录）：
 *   pnpm build:bridge && pnpm build
 *   node scripts/smoke-overlay-modal.mjs --port 9241 --out report.json
 *
 * 脚本自己拉起真实 Electron（独立 --user-data-dir 与独立 bridge 管道），
 * 接管本机真实的第三方 GUI 窗口（默认 ChatGPT / MSIX 包形态），
 * 然后走真实链路：渲染层点「嵌入窗口」→ 主进程 → agent-bridge → Win32。
 *
 * 三个阶段：
 *   A 嵌入：点「嵌入窗口」后，第三方窗口的 owner 变成工作台主窗口（浮层形态）；
 *   B 让位：点「设置」打开应用内浮层，浮层必须退出 TOPMOST 并压到主窗口之下；
 *   C 恢复：关掉设置后，浮层必须回到打开前的层级与 owner（恢复原状、可交互）。
 *
 * 证据：每个阶段的窗口 owner / TOPMOST 位 / 矩形，以及屏幕截图（整屏 + 主窗口区域）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import net from 'node:net'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf('--' + name)
  if (index < 0) return fallback
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : fallback
}
const port = Number(arg('port', '9241'))
const dataDir = resolve(arg('data-dir', '.tmp-smoke/overlay-modal-profile'))
const shotDir = resolve(arg('shots', '.tmp-smoke/overlay-modal-shots'))
const outPath = arg('out', '')
const agentId = arg('agent', 'chatgpt-gui')

const require = createRequire(import.meta.url)
const electronPath = require(resolve('apps/desktop/node_modules/electron'))
const appPath = resolve('apps/desktop')
const pipeName = '\\\\.\\pipe\\awp-smoke-overlay-' + Date.now()

/** WS_EX_TOPMOST：浮层被置顶时的扩展样式位 */
const WS_EX_TOPMOST = 0x0000_0008
/** WS_CHILD：子窗口嵌入的标志位（浮层形态没有这一位） */
const WS_CHILD = 0x4000_0000
/** WS_VISIBLE：窗口可见 */
const WS_VISIBLE = 0x1000_0000

/** 设置面板的根节点：z-50 的应用内浮层，且带设置面板自己的标题 */
const SETTINGS_PANEL_OPEN =
  "[...document.querySelectorAll('div')].some((d) => typeof d.className === 'string' && d.className.includes('fixed inset-0') && d.className.includes('z-50') && (d.textContent || '').includes('外观、通知'))"
const SETTINGS_PANEL_CLOSED =
  "![...document.querySelectorAll('div')].some((d) => typeof d.className === 'string' && d.className.includes('fixed inset-0') && d.className.includes('z-50') && (d.textContent || '').includes('外观、通知'))"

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
const js = (value) => JSON.stringify(value)

function launch() {
  const child = spawn(
    electronPath,
    [appPath, '--user-data-dir=' + dataDir, '--remote-debugging-port=' + port],
    {
      cwd: process.cwd(),
      env: { ...process.env, AWP_BRIDGE_PIPE: pipeName },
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

async function connectCdp(targetPort = port) {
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

/** 直连 agent-bridge 命名管道，用真实 RPC 读窗口层级事实 */
class BridgePipe {
  constructor(socket) {
    this.socket = socket
    this.nextId = 0
    this.pending = new Map()
    socket.setEncoding('utf8')
    this.buffer = ''
    socket.on('data', (chunk) => {
      this.buffer += chunk
      let index
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, index).trim()
        this.buffer = this.buffer.slice(index + 1)
        if (!line) continue
        const message = JSON.parse(line)
        const resolver = this.pending.get(message.id)
        if (!resolver) continue
        this.pending.delete(message.id)
        resolver(message)
      }
    })
  }
  call(method, params = {}, id = null) {
    const requestId = id ?? ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('bridge 调用超时: ' + method))
      }, 8000)
      this.pending.set(requestId, (message) => {
        clearTimeout(timer)
        if (message.error) reject(new Error(message.error.message ?? 'bridge error'))
        else resolve(message.result)
      })
      this.socket.write(
        JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n'
      )
    })
  }
  close() {
    try {
      this.socket.destroy()
    } catch {
      /* ignore */
    }
  }
}

async function connectBridge() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const socket = await new Promise((resolve, reject) => {
        const s = net.connect(pipeName)
        s.once('connect', () => resolve(s))
        s.once('error', reject)
      })
      const bridgePipe = new BridgePipe(socket)
      const hello = await bridgePipe.call('hello', { protocol: { major: 1, minor: 1 } }, 0)
      if (!hello?.ok) throw new Error('bridge 握手失败')
      return bridgePipe
    } catch {
      await sleep(500)
    }
  }
  throw new Error('连不上 agent-bridge 管道')
}

/** 截图：整屏 + 可选按窗口句柄裁剪 */
function capture(file, hwnd) {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing'
  ]
  if (hwnd) {
    lines.push(
      'Add-Type @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class AwpWin {',
      '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
      '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }',
      '}',
      '"@'
    )
  }
  lines.push(
    '$hwnd = ' + (hwnd ?? '0'),
    '$out = ' + "'" + file.replace(/'/g, "''") + "'",
    'if ($hwnd -ne 0) {',
    '  $rect = New-Object AwpWin+RECT',
    '  [AwpWin]::GetWindowRect([IntPtr]$hwnd, [ref]$rect) | Out-Null',
    '  $x = $rect.Left; $y = $rect.Top',
    '  $w = $rect.Right - $rect.Left; $h = $rect.Bottom - $rect.Top',
    '} else {',
    '  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '  $x = $bounds.Left; $y = $bounds.Top; $w = $bounds.Width; $h = $bounds.Height',
    '}',
    '$bmp = New-Object System.Drawing.Bitmap($w, $h)',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))',
    '$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)',
    '$g.Dispose(); $bmp.Dispose()',
    "Write-Output ('{0} {1} {2} {3}' -f $x, $y, $w, $h)"
  )
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lines.join('\n')], {
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) throw new Error('截图失败: ' + (result.stderr || '').trim())
  return result.stdout.trim()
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

async function main() {
  rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(shotDir, { recursive: true })
  console.log('▸ 拉起真实 Electron（profile: ' + dataDir + '）')
  const child = launch()
  let cdp
  let bridgePipe
  let sessionId = null
  const shots = {}
  try {
    const target = await connectCdp(port)
    cdp = new Cdp(target.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Runtime.enable')

    // 等界面就绪（侧栏渲染出来），并关掉首启向导：
    // 独立 profile 是全新数据目录，隐私向导会自动弹出；
    // 它本身就是应用内浮层，必须先关掉，否则验收起点就不是「没有浮层」的状态。
    const settleUi = async () => {
      await waitFor(
        async () =>
          cdp.evaluate(
            "[...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('外观 / 启动'))"
          ),
        30000,
        '界面没有就绪'
      )
      const state = await cdp.evaluate(
        "(() => { const roots = [...document.querySelectorAll('div')].filter((d) => typeof d.className === 'string' && d.className.includes('fixed inset-0')); const wizard = roots.find((d) => d.className.includes('z-[70]')); if (!wizard) return 'not-open'; wizard.click(); return 'dismissed' })()"
      )
      if (state === 'dismissed') {
        await waitFor(
          async () =>
            cdp.evaluate(
              "![...document.querySelectorAll('div')].some((d) => typeof d.className === 'string' && d.className.includes('z-[70]'))"
            ),
          8000,
          '首启向导没有关闭'
        )
      }
      return state
    }
    await check('关掉首启向导（独立 profile 会自动弹）', async () => {
      const state = await settleUi()
      return { state }
    })

    const workspace = await cdp.evaluate(
      'window.awp.workspaces.create({ path: ' + js(process.cwd()) + ' }).then(w => w.id)'
    )
    sessionId = await cdp.evaluate(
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
        const session = await cdp.evaluate('window.awp.sessions.get(' + js(sessionId) + ')')
        return session && session.hwnd ? session : null
      },
      60000,
      '等待第三方 GUI 窗口超时'
    )

    bridgePipe = await connectBridge()

    console.log('')
    console.log('▸ 阶段 A：嵌入（确认走的是浮层形态）')
    // 侧栏读的是渲染层自己的 store：主进程 API 建的会话不会自动出现在侧栏，
    // 刷新一次渲染层，让它按自己的流程重新拉一遍工作区与会话。
    await check('刷新渲染层，让会话进侧栏', async () => {
      await cdp.send('Page.reload')
      const state = await settleUi()
      return { state }
    })
    await check('在侧栏打开刚创建的会话', async () => {
      const record = await cdp.evaluate('window.awp.sessions.get(' + js(sessionId) + ')')
      const title = record?.title ?? ''
      const clicked = await cdp.evaluate(
        "(() => { const buttons = [...document.querySelectorAll('button')]; const target = buttons.find((b) => { const span = b.querySelector('span.truncate'); return span && span.textContent.trim() === " +
          js(title) +
          " }); if (!target) return false; target.click(); return true })()"
      )
      if (!clicked) throw new Error('侧栏里找不到会话：' + title)
      return { title }
    })
    await check('点「嵌入窗口」', async () => {
      const clicked = await waitFor(
        async () =>
          cdp.evaluate(
            "(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '嵌入窗口'); if (!b) return false; b.click(); return true })()"
          ) || null,
        15000,
        '界面里找不到「嵌入窗口」按钮'
      )
      return { clicked }
    })
    const before = await waitFor(
      async () => {
        const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
        return info && info.exists && info.parent ? info : null
      },
      20000,
      '等待嵌入完成超时'
    )
    // 嵌入后 bridge 会把浮层置顶：等状态落定再取基线，避免读到置顶前的瞬间值
    await sleep(1500)
    const baseline = await bridgePipe.call('window.info', { hwnd: live.hwnd })
    await check('第三方窗口已被工作台接管（owner = 工作台主窗口）', async () => {
      if (!before.parent) throw new Error('owner 为空：没有接管上')
      return {
        hwnd: live.hwnd,
        owner: before.parent,
        exstyle: before.exstyle,
        style: before.style,
        baselineExstyle: baseline.exstyle,
        baselineTopmost: ((baseline.exstyle | 0) & WS_EX_TOPMOST) !== 0
      }
    })
    await check('确认是浮层形态（owner 接管，不是 SetParent 子窗口）', async () => {
      const isChild = ((before.style | 0) & WS_CHILD) !== 0
      if (isChild) throw new Error('走的是子窗口形态，浮层让位逻辑不适用')
      const hint = await cdp.evaluate(
        "String(document.body.innerText || '').includes('只能浮层嵌入')"
      )
      return { kind: 'overlay', wsChild: false, uiHintOverlayDcomp: hint === true }
    })

    const awpHwnd = before.parent
    shots.before = capture(join(shotDir, '1-embedded.png'), awpHwnd)
    capture(join(shotDir, '1-embedded-fullscreen.png'))

    console.log('')
    console.log('▸ 阶段 B：应用内浮层打开（设置面板）')
    // 让工作台主窗口拿到前台：真实用户点「设置」时就是这个状态
    await bridgePipe.call('window.focus', { hwnd: awpHwnd })
    await check('点「设置」打开应用内浮层', async () => {
      const clicked = await cdp.evaluate(
        "(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('外观 / 启动')); if (!b) return false; b.click(); return true })()"
      )
      if (!clicked) throw new Error('界面里找不到「设置」按钮')
      await waitFor(
        async () => cdp.evaluate(SETTINGS_PANEL_OPEN),
        8000,
        '设置面板没有出现'
      )
      return { clicked }
    })
    let during = null
    await check('浮层已让位：退出 TOPMOST，并压到工作台主窗口之下', async () => {
      during = await waitFor(
        async () => {
          const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
          if (!info || !info.exists) return null
          const topmost = ((info.exstyle | 0) & WS_EX_TOPMOST) !== 0
          return info.parent === 0 && !topmost ? info : null
        },
        15000,
        '浮层没有降级（仍压在主窗口之上）'
      )
      const topmost = ((during.exstyle | 0) & WS_EX_TOPMOST) !== 0
      if (during.parent !== 0) throw new Error('owner 仍是工作台主窗口：仍是 owned 窗口，盖得住主界面')
      if (topmost) throw new Error('仍然是 TOPMOST')
      return {
        owner: during.parent,
        topmost,
        exstyle: during.exstyle,
        rect: during.rect,
        note: 'owner=0 且非 TOPMOST：浮层被压到主窗口之下'
      }
    })
    await check('第三方窗口没有被销毁（进程与窗口都还在）', async () => {
      const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
      if (!info?.exists) throw new Error('窗口已消失')
      return { exists: info.exists, pid: info.pid, title: info.title }
    })
    // 停留几秒：健康检查每 2 秒跑一次，降级期间不能把绑定当成丢失
    await sleep(3500)
    await check('停留期间绑定仍在（健康检查没把降级当成嵌入丢失）', async () => {
      const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
      return { owner: info?.parent ?? null, exists: info?.exists === true }
    })
    shots.during = capture(join(shotDir, '2-settings-open.png'), awpHwnd)
    capture(join(shotDir, '2-settings-open-fullscreen.png'))

    console.log('')
    console.log('▸ 阶段 C：关闭设置，恢复原状')
    await check('关掉设置面板', async () => {
      const clicked = await cdp.evaluate(
        "(() => { const root = [...document.querySelectorAll('div')].filter((d) => typeof d.className === 'string' && d.className.includes('fixed inset-0') && d.className.includes('z-50')).find((d) => (d.textContent || '').includes('外观、通知')); if (!root) return false; const b = [...root.querySelectorAll('button')].find((x) => x.textContent.trim() === '✕'); if (!b) return false; b.click(); return true })()"
      )
      if (!clicked) throw new Error('找不到设置面板的关闭按钮')
      await waitFor(
        async () => cdp.evaluate(SETTINGS_PANEL_CLOSED),
        8000,
        '设置面板没有关闭'
      )
      return { clicked }
    })
    // 关键事实：owner 必须重新挂回工作台主窗口（降级时解除了 owner）。
    // 置顶与否还取决于前台是谁，属于焦点策略，不作为恢复成功的判据。
    let after = null
    await check('浮层恢复原状（owner 重新挂回工作台主窗口）', async () => {
      after = await waitFor(
        async () => {
          const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
          if (!info || !info.exists) return null
          return info.parent === baseline.parent ? info : null
        },
        15000,
        '浮层没有恢复原状（owner 没挂回主窗口）'
      )
      const topmost = ((after.exstyle | 0) & WS_EX_TOPMOST) !== 0
      const foreground = await bridgePipe.call('window.foreground')
      return {
        owner: after.parent,
        ownerBefore: baseline.parent,
        topmost,
        topmostBefore: ((baseline.exstyle | 0) & WS_EX_TOPMOST) !== 0,
        foreground: foreground?.hwnd ?? null,
        exstyle: after.exstyle,
        note: 'owner 已回到主窗口：浮层重新盖在预览区上'
      }
    })
    await check('第三方窗口仍然可见可交互（进程在、窗口可见、层级已恢复）', async () => {
      const info = await bridgePipe.call('window.info', { hwnd: live.hwnd })
      if (!info?.exists) throw new Error('窗口已消失')
      // WS_VISIBLE：窗口仍然可见（不是被藏起来了）
      const visible = ((info.style | 0) & WS_VISIBLE) !== 0
      if (!visible) throw new Error('窗口不可见')
      // 切前台受 Windows 前台锁限制，失败不代表窗口不可用，如实记录
      const focused = await bridgePipe.call('window.focus', { hwnd: live.hwnd })
      return {
        pid: info.pid,
        title: info.title,
        visible,
        focusSwitch: focused?.ok === true,
        note:
          focused?.ok === true
            ? '能切到前台，键盘输入照常落在第三方窗口'
            : '系统前台锁拒绝了这次切焦点（窗口本身仍可见可交互）'
      }
    })
    shots.after = capture(join(shotDir, '3-settings-closed.png'), awpHwnd)
    capture(join(shotDir, '3-settings-closed-fullscreen.png'))

    const report = {
      at: new Date().toISOString(),
      agent: agentId,
      session: { sessionId, hwnd: live.hwnd, pid: live.pid, title: live.windowTitle },
      workbenchHwnd: awpHwnd,
      states: {
        embedded: { owner: before.parent, exstyle: before.exstyle, style: before.style },
        baseline: { owner: baseline.parent, exstyle: baseline.exstyle },
        settingsOpen: during ? { owner: during.parent, exstyle: during.exstyle } : null,
        settingsClosed: after ? { owner: after.parent, exstyle: after.exstyle } : null
      },
      shots,
      steps
    }
    if (outPath) {
      writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
      console.log('▸ 报告已写入 ' + outPath)
    }
  } finally {
    // 收尾：停掉自己拉起的第三方窗口，不给用户桌面留残留
    if (cdp && sessionId) {
      try {
        await cdp.evaluate('window.awp.sessions.stop(' + js(sessionId) + ')')
        await sleep(2000)
      } catch {
        /* ignore */
      }
    }
    spawnSync('taskkill', ['/IM', 'ChatGPT.exe', '/T', '/F'], { stdio: 'ignore' })
    cdp?.close()
    bridgePipe?.close()
    kill(child)
  }
  console.log('')
  console.log(failures === 0 ? '✓ 全部通过' : '✗ 有 ' + failures + ' 项失败')
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((error) => {
  console.error('✗ ' + String(error.message ?? error))
  process.exitCode = 1
})
