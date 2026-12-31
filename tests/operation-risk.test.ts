import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyOperation, describeVerdict, evaluatePathScope } from '../packages/core/src/operations'
import { capabilityDistribution } from '../packages/core/src/capabilities'
import { IPC } from '../packages/core/src/ipc'

const REPO_ROOT = 'C:\\ws\\repo'

test('read 通道：不需要二次确认', () => {
  const verdict = classifyOperation(IPC.sessionsList, {})
  assert.equal(verdict.known, true)
  assert.equal(verdict.capability, 'read')
  assert.equal(verdict.requiresConfirmation, false)
  assert.equal(verdict.outsideRoots, false)
})

test('write 通道：不需要二次确认', () => {
  const verdict = classifyOperation(IPC.settingsSetTerminal, { fontSize: 14 })
  assert.equal(verdict.capability, 'write')
  assert.equal(verdict.requiresConfirmation, false)
})

test('destructive 通道：需要二次确认', () => {
  const verdict = classifyOperation(IPC.gitCommit, { repoId: 'abc', message: 'chore: x' })
  assert.equal(verdict.baseCapability, 'destructive')
  assert.equal(verdict.capability, 'destructive')
  assert.equal(verdict.requiresConfirmation, true)
})

test('未登记的通道按 fail-closed 处理', () => {
  const verdict = classifyOperation('not:a:channel', {})
  assert.equal(verdict.known, false)
  assert.equal(verdict.capability, 'destructive')
  assert.equal(verdict.requiresConfirmation, true)
  assert.ok(verdict.reasons.some((reason) => reason.code === 'unknown-channel'))
})

test('git:diff 的路径逃出仓库根时升级为 destructive', () => {
  const verdict = classifyOperation(
    IPC.gitDiff,
    { repoId: 'abc', path: '..\\..\\Windows\\System32\\config' },
    { repoRoot: REPO_ROOT }
  )
  assert.equal(verdict.baseCapability, 'read')
  assert.equal(verdict.capability, 'destructive')
  assert.equal(verdict.requiresConfirmation, true)
  assert.equal(verdict.outsideRoots, true)
  assert.ok(verdict.reasons.some((reason) => reason.code === 'path-escape'))
  assert.equal(verdict.paths[0]?.resolved, 'C:\\Windows\\System32\\config')
  assert.equal(verdict.paths[0]?.inside, false)
})

test('git:diff 的路径在仓库内时保持 read', () => {
  const verdict = classifyOperation(
    IPC.gitDiff,
    { repoId: 'abc', path: 'src/app.ts' },
    { repoRoot: REPO_ROOT }
  )
  assert.equal(verdict.capability, 'read')
  assert.equal(verdict.outsideRoots, false)
  assert.equal(verdict.paths[0]?.resolved, 'C:\\ws\\repo\\src\\app.ts')
  assert.equal(verdict.paths[0]?.inside, true)
})

test('git:revert-file 的路径逃逸时判定为越界', () => {
  const verdict = classifyOperation(
    IPC.gitRevertFile,
    { repoId: 'abc', path: '..\\escape.txt' },
    { repoRoot: REPO_ROOT }
  )
  assert.equal(verdict.capability, 'destructive')
  assert.equal(verdict.outsideRoots, true)
  assert.equal(verdict.paths[0]?.resolved, 'C:\\ws\\escape.txt')
})

test('workspaces:create 是「建立根」的写入，不算越界', () => {
  const verdict = classifyOperation(
    IPC.workspacesCreate,
    { path: 'D:\\projects\\demo' },
    { workspaceRoot: 'C:\\ws' }
  )
  assert.equal(verdict.capability, 'write')
  assert.equal(verdict.outsideRoots, false)
  assert.equal(verdict.paths[0]?.resolved, 'D:\\projects\\demo')
})

test('junction 指向仓库外时同样被判为危险操作', () => {
  const realpath = (target: string): string => {
    const map: Record<string, string> = {
      'C:\\ws\\repo': 'C:\\ws\\repo',
      'C:\\ws\\repo\\link': 'C:\\outside',
      'C:\\ws\\repo\\link\\x.txt': 'C:\\outside\\x.txt'
    }
    const hit = map[target]
    if (hit) return hit
    throw new Error('ENOENT: ' + target)
  }
  const verdict = classifyOperation(
    IPC.gitDiff,
    { repoId: 'abc', path: 'link\\x.txt' },
    { repoRoot: REPO_ROOT, realpath }
  )
  assert.equal(verdict.capability, 'destructive')
  assert.equal(verdict.outsideRoots, true)
  assert.ok(verdict.reasons.some((reason) => reason.code === 'link-escape'))
})

test('绝对路径参数必须落在允许的根内', () => {
  const spec = {
    name: 'target',
    scope: 'absolute' as const,
    access: 'write' as const,
    description: '任意绝对路径'
  }
  const inside = evaluatePathScope(spec, { target: 'C:\\ws\\data\\out.txt' }, {
    workspaceRoot: 'C:\\ws',
    appDataRoot: 'C:\\Users\\me\\AppData\\AgentWorkPlatform'
  })
  assert.equal(inside.path?.inside, true)
  assert.equal(inside.escalate, false)

  const outside = evaluatePathScope(spec, { target: 'C:\\Windows\\System32\\drivers\\etc\\hosts' }, {
    workspaceRoot: 'C:\\ws',
    appDataRoot: 'C:\\Users\\me\\AppData\\AgentWorkPlatform'
  })
  assert.equal(outside.path?.inside, false)
  assert.equal(outside.escalate, true)
  assert.ok(outside.reasons.some((reason) => reason.code === 'path-outside-root'))
})

test('找不到根时不放行，按无法确认处理', () => {
  const verdict = classifyOperation(IPC.gitDiff, { repoId: 'abc', path: 'src/app.ts' })
  assert.equal(verdict.capability, 'destructive')
  assert.ok(verdict.reasons.some((reason) => reason.code === 'root-unknown'))
})

test('判定结果结构完整：等级、原因、涉及的路径都在', () => {
  const verdict = classifyOperation(
    IPC.gitDiff,
    { repoId: 'abc', path: 'src/app.ts' },
    { repoRoot: REPO_ROOT }
  )
  assert.equal(verdict.channel, IPC.gitDiff)
  assert.equal(verdict.baseCapability, 'read')
  assert.equal(verdict.capability, 'read')
  assert.ok(Array.isArray(verdict.reasons))
  assert.ok(verdict.reasons.length > 0)
  assert.equal(verdict.paths.length, 1)
  assert.ok(describeVerdict(verdict).includes(IPC.gitDiff))
})

test('能力分布统计与登记表条数一致', () => {
  const distribution = capabilityDistribution()
  // 79 条基线 + 5 条 security 通道 + P2-6 的 2 条归档开关通道 + 应用内浮层 1 条 + native-agent 32 条
  assert.equal(distribution.read + distribution.write + distribution.destructive, 119)
})
