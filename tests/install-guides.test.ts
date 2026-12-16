import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentRuntime } from '../packages/core/src/types'
import {
  INSTALL_GUIDES,
  buildInstallGuideViews,
  getInstallGuide,
  listInstallGuides,
  primaryInstallCommand,
  toInstallGuideView
} from '../packages/registry/src/install-guides'
import { createDemoFiles } from '../packages/registry/src/demo'

const AGENTS_DIR = fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))

/** registry 里登记的全部 Agent id（直接从 manifest 目录读，避免两份清单各写一遍） */
const MANIFEST_IDS: string[] = readdirSync(AGENTS_DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => (JSON.parse(readFileSync(join(AGENTS_DIR, name), 'utf8')) as { id: string }).id)

function runtime(id: string, name: string, available: boolean): AgentRuntime {
  return {
    id,
    name,
    kind: 'cli',
    control: 'pty',
    executables: [],
    versionArgs: [],
    spawn: { args: [], env: {} },
    capabilities: [],
    discover: [],
    home: [],
    installHints: { appDataDirs: [], registryNames: [], appPaths: [] },
    resolvedPath: null,
    resolvedVersion: null,
    available,
    detectedVia: 'none'
  }
}

test('registry 里的每个 Agent 都有一条安装指引', () => {
  assert.ok(MANIFEST_IDS.length >= 10, 'registry 至少要覆盖 10 类 Agent')
  for (const id of MANIFEST_IDS) {
    const guide = getInstallGuide(id)
    assert.ok(guide, `Agent ${id} 缺少安装指引`)
    assert.equal(guide.agentId, id)
  }
  assert.equal(listInstallGuides().length, MANIFEST_IDS.length)
})

test('每条指引都有官方链接与至少一条可复制命令', () => {
  for (const guide of listInstallGuides()) {
    assert.ok(guide.officialUrl, `${guide.agentId} 缺少官方安装页链接`)
    assert.match(guide.officialUrl, /^https:\/\//, `${guide.agentId} 的官方链接必须是 https`)
    assert.ok(guide.commands.length > 0, `${guide.agentId} 缺少可复制的安装命令`)
    for (const command of guide.commands) {
      assert.ok(command.command.trim().length > 0, `${guide.agentId} 有空命令`)
      assert.ok(command.label.trim().length > 0, `${guide.agentId} 有命令没写说明`)
    }
  }
})

test('核对过的指引必须写核对日期与出处；没核对的不许假装核对过', () => {
  for (const guide of listInstallGuides()) {
    if (guide.verified) {
      assert.ok(guide.verifiedAt, `${guide.agentId} 标了已核对却没写日期`)
      assert.ok(guide.evidence, `${guide.agentId} 标了已核对却没写出处页面`)
      assert.match(guide.evidence, /https:\/\//, `${guide.agentId} 的出处必须是链接`)
    } else {
      assert.equal(guide.verifiedAt, undefined)
      assert.equal(guide.evidence, undefined)
    }
  }
})

test('未安装的 Agent 才会出现在安装指引里，已安装的不出现', () => {
  const agents = [
    runtime('claude-code', 'Claude Code CLI', false),
    runtime('codex', 'Codex CLI', true)
  ]
  const views = buildInstallGuideViews(agents)
  assert.equal(views.length, 1)
  assert.equal(views[0].agentId, 'claude-code')
  assert.equal(views[0].actionable, true)
})

test('「未安装 → 给指引 → 复制命令」这条路径拿得到可复制的内容', () => {
  const agents = MANIFEST_IDS.map((id) => runtime(id, id, false))
  const views = buildInstallGuideViews(agents)
  assert.equal(views.length, MANIFEST_IDS.length)
  for (const view of views) {
    assert.ok(view.officialUrl, `${view.agentId} 没给出官方安装页`)
    const command = primaryInstallCommand(view)
    assert.ok(command, `${view.agentId} 没给出可复制命令`)
    assert.ok(command.command.trim().length > 0)
  }
})

test('已核对过的指引排在前面，用户先看到能直接抄命令的', () => {
  const agents = [
    runtime('workbuddy', 'WorkBuddy', false),
    runtime('gemini', 'Gemini CLI', false)
  ]
  const views = buildInstallGuideViews(agents)
  assert.equal(views.length, 2)
  assert.equal(views[0].verified, true)
  assert.equal(views[1].verified, true)
})

test('没有指引数据的 Agent 返回 null，不会渲染出空白卡片', () => {
  assert.equal(toInstallGuideView(runtime('not-a-real-agent', '不存在', false)), null)
})

test('安装指引不包含任何自动执行第三方的行为描述', () => {
  for (const guide of listInstallGuides()) {
    const text = `${guide.notes ?? ''} ${guide.commands.map((c) => c.command).join(' ')}`
    assert.ok(
      !/本应用.{0,6}(自动下载|自动安装|自动执行)/.test(text),
      `${guide.agentId} 的文案里不能出现自动下载/安装的说法`
    )
  }
})

test('演示数据自洽：两个文件、每个都有可渲染的 hunk', () => {
  const files = createDemoFiles(1)
  assert.equal(files.length, 2)
  for (const file of files) {
    assert.ok(file.patch, `${file.path} 缺 patch`)
    assert.match(file.patch, /^--- /)
    assert.ok(file.hunks.length > 0, `${file.path} 没有 hunk`)
    for (const hunk of file.hunks) {
      assert.equal(hunk.status, 'pending')
      assert.ok(hunk.additions + hunk.deletions > 0)
    }
  }
  // 每次调用都要给新对象：向导里改的是内存副本
  const second = createDemoFiles(2)
  assert.notEqual(files[0], second[0])
})
