import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  APPROVAL_PATTERNS,
  DEFAULT_WAITING_OPTIONS,
  WaitingDetector,
  matchApproval,
  matchLiveToArchive,
  stripAnsi
} from '../packages/core/src/waiting'

test('ANSI 与控制字符被剥掉', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m'), 'red')
  assert.equal(stripAnsi('a\u0000b\u0007c'), 'abc')
  assert.equal(stripAnsi('\u001b]0;title\u0007ok'), 'ok')
})

test('识别各家 Agent 的授权确认提示', () => {
  const cases = [
    'Do you want to proceed?',
    'Allow command',
    'Permission required',
    '[y/n]',
    '(y/N)',
    '1. Yes',
    '是否允许执行该命令？',
    '需要您的确认'
  ]
  for (const text of cases) {
    const hit = matchApproval(text)
    assert.ok(hit, 'should match: ' + text)
    assert.ok(hit.label.length > 0)
  }
})

test('普通输出不误判为授权提示', () => {
  const negatives = [
    'Reading file src/index.ts',
    'Running tests...',
    'Done. 3 files changed',
    'Error: file not found'
  ]
  for (const text of negatives) {
    assert.equal(matchApproval(text), null, 'should not match: ' + text)
  }
})

test('授权提示只在输出尾部匹配（避免整段历史误触发）', () => {
  const detector = new WaitingDetector()
  detector.start(0)
  const history = 'Do you want to proceed?\n' + 'x'.repeat(5000) + '\nBuilding project...'
  detector.push(history, 1000)
  assert.equal(detector.isWaiting, false)

  detector.push('\nDo you want to proceed?', 2000)
  assert.equal(detector.isWaiting, true)
  assert.equal(detector.waitingKind, 'approval')
})

test('等待状态在 Agent 真正继续输出后恢复', () => {
  const detector = new WaitingDetector()
  detector.start(0)
  detector.push('Do you want to proceed?', 1000)
  assert.equal(detector.isWaiting, true)

  detector.push('\nWorking on it now, this is a longer progress message.', 2000)
  assert.equal(detector.isWaiting, false)
})

test('TUI 转圈 / 重绘不会把等待状态冲掉', () => {
  const detector = new WaitingDetector()
  detector.start(0)
  detector.push('Do you want to proceed?', 1000)
  assert.equal(detector.isWaiting, true)

  for (let i = 0; i < 5; i += 1) {
    detector.push('\u001b[?25l\u280b\u001b[?25h', 1100 + i * 100)
  }
  assert.equal(detector.isWaiting, true, 'spinner 不应解除等待')
  assert.equal(detector.waitingKind, 'approval')
})

test('用户输入会让会话离开等待态', () => {
  const detector = new WaitingDetector()
  detector.start(0)
  detector.push('Allow this command?', 1000)
  assert.equal(detector.isWaiting, true)

  detector.notifyUserInput()
  assert.equal(detector.isWaiting, false)
})

test('空闲超时判定为 idle，但冷启动宽限期内不判定', () => {
  const opts = { idleThresholdMs: 1000, warmupMs: 500, maxBuffer: 100, tailWindow: 50 }
  const detector = new WaitingDetector(opts)
  detector.start(0)

  detector.tick(400)
  assert.equal(detector.isWaiting, false)

  detector.tick(2000)
  assert.equal(detector.isWaiting, true)
  assert.equal(detector.waitingKind, 'idle')
  assert.equal(detector.waitingReason, '长时间无输出')
})

test('空闲等待后有实质输出即恢复', () => {
  const opts = { idleThresholdMs: 1000, warmupMs: 500, maxBuffer: 100, tailWindow: 50 }
  const detector = new WaitingDetector(opts)
  detector.start(0)
  detector.tick(2000)
  assert.equal(detector.isWaiting, true)

  detector.push('\nstill working', 2500)
  assert.equal(detector.isWaiting, false)
})

test('TUI 反复重绘同一段提示不会反复上报', () => {
  const detector = new WaitingDetector()
  detector.start(0)
  assert.equal(detector.push('Do you want to proceed?', 1000), true)
  assert.equal(detector.push('Do you want to proceed?', 1200), false)
  assert.equal(detector.isWaiting, true)
})

test('每条特征都有标签且正则可编译', () => {
  for (const entry of APPROVAL_PATTERNS) {
    assert.ok(entry.label.length > 0)
    assert.ok(entry.pattern instanceof RegExp)
  }
})

test('默认阈值是分钟级，不会因为瞬时停顿就判定等待', () => {
  assert.ok(DEFAULT_WAITING_OPTIONS.idleThresholdMs >= 30_000)
  assert.ok(DEFAULT_WAITING_OPTIONS.warmupMs >= 10_000)
})

test('live 与归档的配对要求同 Agent、同目录、时间有重叠', () => {
  const archived = {
    id: 'claude-code:abc',
    agentId: 'claude-code',
    cwd: 'C:/work/demo',
    startedAt: 1000,
    endedAt: 5000
  }
  const live = {
    agentId: 'claude-code',
    cwd: 'C:/work/demo',
    startedAt: 900,
    endedAt: 4000
  }
  assert.equal(matchLiveToArchive(live, archived), true)
  assert.equal(matchLiveToArchive({ ...live, agentId: 'codex' }, archived), false)
  assert.equal(matchLiveToArchive({ ...live, cwd: 'C:/work/other' }, archived), false)
  assert.equal(
    matchLiveToArchive({ ...live, startedAt: 9_000_000, endedAt: 9_100_000 }, archived),
    false
  )
})

test('目录比较忽略大小写与末尾分隔符（Windows 特性）', () => {
  const archived = {
    id: 'a:1',
    agentId: 'pi',
    cwd: 'C:/Work/Demo/',
    startedAt: 1000,
    endedAt: 2000
  }
  const live = {
    agentId: 'pi',
    cwd: 'c:\\work\\demo',
    startedAt: 900,
    endedAt: 1500
  }
  assert.equal(matchLiveToArchive(live, archived), true)
})