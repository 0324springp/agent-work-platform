#!/usr/bin/env node
/**
 * 实机冒烟：驱动真实运行的 Electron 应用，走一遍主要路径并检查审计日志。
 *
 * 用法：
 *   1) 先启动应用（带上 --remote-debugging-port）：
 *      electron apps/desktop --user-data-dir=<临时目录> --remote-debugging-port=9222
 *   2) 再跑本脚本：
 *      node scripts/smoke-gate.mjs [--port 9222] [--data-dir <userData 目录>] [--out report.json]
 *
 * 脚本通过 Chrome DevTools Protocol 连到渲染进程，直接调用 window.awp.*，
 * 因此走的是真实的 preload → IPC → 主进程链路，和用户点界面走的是同一条路。
 *
 * 两个阶段：
 *   1. 冒烟：主要路径（打开工作区 → 新建会话 → 审阅 diff）
 *   2. 开关：observe → enforce → confirm → 还原，把每次调用的审计记录对照出来
 */

import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)

function arg(name, fallback) {
  const index = args.indexOf('--' + name)
  if (index < 0) return fallback
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : fallback
}

const port = Number(arg('port', '9222'))
const outPath = arg('out', '')
const dataDir = arg('data-dir', '')
const workspacePath = arg('workspace', process.cwd())

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.nextId = 1
    this.pending = new Map()
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve())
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
    const id = this.nextId++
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
      const text =
        result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        '未知异常'
      throw new Error(String(text).split('\n')[0])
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

async function findTarget() {
  const res = await fetch('http://127.0.0.1:' + port + '/json/list')
  const targets = await res.json()
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) throw new Error('没有找到可调试的页面目标')
  return page
}

const steps = []

async function step(name, fn) {
  const started = Date.now()
  try {
    const value = await fn()
    steps.push({ name, ok: true, ms: Date.now() - started, value })
    console.log('  [OK]   ' + name)
    return value
  } catch (error) {
    const message = String(error.message ?? error)
    steps.push({ name, ok: false, ms: Date.now() - started, error: message })
    console.log('  [FAIL] ' + name + ' → ' + message.split('\n')[0])
    return null
  }
}

function readAuditTail(dir, limit = 200) {
  if (!dir || !existsSync(dir)) return []
  const files = readdirSync(dir)
    .filter((name) => name.startsWith('audit-'))
    .sort()
  const lines = []
  for (const file of files) {
    const content = readFileSync(join(dir, file), 'utf8')
    for (const line of content.split('\n')) {
      if (line.trim()) lines.push(JSON.parse(line))
    }
  }
  return lines.slice(-limit)
}

const js = (value) => JSON.stringify(value)

async function main() {
  console.log('▸ 连接 CDP 目标…')
  const target = await findTarget()
  const cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Runtime.enable')

  console.log('▸ 阶段一：主要路径冒烟')
  const hasApi = await step('preload 暴露 window.awp', () =>
    cdp.evaluate('typeof window.awp === "object" && typeof window.awp.app === "object"')
  )
  if (!hasApi) {
    console.log('✗ preload 没生效，后续步骤全部跳过')
    cdp.close()
    return
  }

  await step('app:info', () => cdp.evaluate('window.awp.app.info()'))
  await step('读取闸门开关', () => cdp.evaluate('window.awp.security.getSettings()'))

  const workspace = await step('打开工作区（workspaces:create）', () =>
    cdp.evaluate(
      'window.awp.workspaces.create({ path: ' + js(workspacePath) + ' }).then(w => ({ id: w.id, path: w.path }))'
    )
  )
  await step('工作区列表', () =>
    cdp.evaluate('window.awp.workspaces.list().then(w => w.length)')
  )

  const agents = await step('Agent 清单', () =>
    cdp.evaluate('window.awp.agents.list().then(a => a.map(x => x.id + ":" + x.available))')
  )
  const usable = Array.isArray(agents)
    ? agents.filter((item) => String(item).endsWith(':true')).map((item) => item.split(':')[0])
    : []

  if (usable.length > 0 && workspace) {
    const created = await step('新建会话（sessions:create + sessions:start）', () =>
      cdp.evaluate(
        'window.awp.sessions.create({ agentId: ' +
          js(usable[0]) +
          ', workspaceId: ' +
          js(workspace.id) +
          ' }).then(s => window.awp.sessions.start({ sessionId: s.id, cols: 120, rows: 32 }).then(() => s.id))'
      )
    )
    if (created) {
      await step('停止会话（sessions:stop）', () =>
        cdp.evaluate('window.awp.sessions.stop(' + js(created) + ').then(() => "ok")')
      )
    }
  } else {
    console.log('  [SKIP] 新建会话 → 本机没有可用的 Agent')
    steps.push({ name: '新建会话', ok: true, skipped: true, note: '本机没有可用的 Agent' })
  }

  await step('改动集合列表（审阅 diff 路径）', () =>
    cdp.evaluate('window.awp.changes.list().then(c => c.length)')
  )
  const repos = await step('git 仓库列表', () =>
    cdp.evaluate('window.awp.git.repos().then(r => r.map(x => ({ id: x.id, path: x.path })))')
  )
  if (Array.isArray(repos) && repos.length > 0) {
    await step('git status', () =>
      cdp.evaluate(
        'window.awp.git.status(' + js(repos[0].id) + ').then(s => s.files.length)'
      )
    )
    await step('git diff（越界路径，闸门应判定为 destructive）', () =>
      cdp.evaluate(
        'window.awp.git.diff(' +
          js(repos[0].id) +
          ', "..\\\\..\\\\Windows\\\\System32\\\\config").then(d => d.path)'
      )
    )
  }

  console.log('')
  console.log('▸ 阶段二：闸门开关对比')

  // observe：只记录不拦截
  await step('observe 模式：越界调用是否被放行', async () => {
    const settings = await cdp.evaluate('window.awp.security.getSettings()')
    if (settings.enforce) {
      await cdp.evaluate('window.awp.security.setSettings({ enforce: false })')
    }
    const outcome = await cdp
      .evaluate(
        'window.awp.git.diff(' +
          js(repos[0].id) +
          ', "..\\\\..\\\\Windows\\\\System32\\\\config")'
      )
      .then(() => '放行')
      .catch((error) => '被拒: ' + String(error.message).split('\n')[0])
    return outcome
  })

  // enforce：越界调用应被主进程直接拒绝
  await step('enforce 模式：越界调用是否被拒绝', async () => {
    await cdp.evaluate('window.awp.security.setSettings({ enforce: true })')
    const outcome = await cdp
      .evaluate(
        'window.awp.git.diff(' +
          js(repos[0].id) +
          ', "..\\\\..\\\\Windows\\\\System32\\\\config")'
      )
      .then(() => '放行（不符合预期）')
      .catch((error) => '被拒: ' + String(error.message).split('\n')[0])
    return outcome
  })

  // confirm：破坏性调用应要求确认，没令牌就不放行
  const confirmOutcome = await step(
    'confirm 模式：破坏性调用是否要求确认',
    async () => {
      await cdp.evaluate('window.awp.security.setSettings({ enforce: true, requireConfirmation: true })')
      const raw = await cdp
        .evaluate('window.awp.sessions.stop("smoke-not-exist")')
        .then(() => '放行（不符合预期）')
        .catch((error) => String(error.message))
      const marker = raw.indexOf('[AWP_CONFIRM_REQUIRED]')
      if (marker < 0) return '未触发确认挑战: ' + raw.split('\n')[0]
      const payload = JSON.parse(raw.slice(marker + '[AWP_CONFIRM_REQUIRED]'.length))
      const approved = await cdp.evaluate(
        'window.awp.security.approve(' + js(payload.challengeId) + ', ' + js(payload.token) + ')'
      )
      const retry = await cdp
        .evaluate('window.awp.sessions.stop("smoke-not-exist")')
        .then(() => '确认后放行')
        .catch((error) => '确认后仍被拒: ' + String(error.message).split('\n')[0])
      return {
        challengeChannel: payload.channel,
        capability: payload.capability,
        approved,
        retry
      }
    }
  )

  // 还原成默认（只记录不拦截）
  await step('还原开关为默认（observe）', async () => {
    await cdp.evaluate(
      'window.awp.security.setSettings({ enforce: false, requireConfirmation: false, audit: true })'
    )
    return cdp.evaluate('window.awp.security.getSettings()')
  })

  const bundle = await step('导出诊断包', () =>
    cdp.evaluate('window.awp.security.exportDiagnostics()')
  )
  if (bundle) {
    console.log(
      '  诊断包：' + bundle.path + '（' + bundle.files + ' 个文件，' + bundle.bytes + ' 字节）'
    )
  }

  console.log('')
  console.log('▸ 审计日志（' + (dataDir ? join(dataDir, 'data', 'logs') : '未指定目录') + '）')
  const logDir = dataDir ? join(dataDir, 'data', 'logs') : ''
  const tail = readAuditTail(logDir)
  for (const record of tail.slice(-16)) {
    console.log(
      '  ' +
        record.ts +
        '  ' +
        record.channel.padEnd(24) +
        ' ' +
        record.capability.padEnd(12) +
        ' ' +
        record.action.padEnd(12) +
        ' mode=' +
        record.mode +
        ' confirmed=' +
        record.confirmed +
        '  ' +
        (record.reasons ?? []).join(',')
    )
  }

  const report = {
    at: new Date().toISOString(),
    target: target.url,
    confirmOutcome,
    steps,
    auditRecords: tail
  }
  if (outPath) {
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
    console.log('▸ 报告已写入 ' + outPath)
  }
  cdp.close()
}

main().catch((error) => {
  console.error('✗ ' + String(error.message ?? error))
  process.exitCode = 1
})
