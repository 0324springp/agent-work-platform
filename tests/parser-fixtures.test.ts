import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  diffValues,
  listAgentFixtures,
  readBaseline,
  summarizeFixture
} from './parser-fixtures'

/**
 * 基线回归：样本 → 期望解析结果。
 *
 * 这条测试**只比对，不写基线**。改了 parser 之后它会变红并打印差异，
 * 确认差异是预期行为后，再显式跑 `pnpm test:baselines` 更新基线。
 */

test('样本集与基线一致（parser 改动会让这里变红）', () => {
  const baseline = readBaseline()
  const fixtures = listAgentFixtures()
  const problems: string[] = []

  // 磁盘上的样本集合必须与基线登记的一致：
  // 新增样本却没更新基线 → 报错（防止新样本悄悄不被回归覆盖）
  const onDisk = fixtures.map((fixture) => fixture.id).sort()
  const registered = Object.keys(baseline.fixtures).sort()
  for (const id of onDisk) {
    if (!registered.includes(id)) problems.push('新增样本未登记进基线：' + id)
  }
  for (const id of registered) {
    if (!onDisk.includes(id)) problems.push('基线里的样本已不存在：' + id)
  }

  for (const fixture of fixtures) {
    const expected = baseline.fixtures[fixture.id]
    if (!expected) continue
    const actual = summarizeFixture(fixture)
    const diff = diffValues(expected, actual)
    if (diff.length === 0) continue
    problems.push(fixture.id + ' 与基线不一致：')
    for (const item of diff) {
      problems.push(
        '  ' + item.path + ': 期望 ' + JSON.stringify(item.expected) + ' / 实际 ' + JSON.stringify(item.actual)
      )
    }
  }

  assert.equal(problems.length, 0, problems.join('\n'))
})

test('基线覆盖全部样本', () => {
  const baseline = readBaseline()
  const ids = Object.keys(baseline.fixtures)
  assert.equal(ids.length, 28)
  assert.ok(ids.includes('claude-code/normal.jsonl'))
  assert.ok(ids.includes('opencode/malformed.json'))
  assert.ok(ids.includes('zcode/normal.json'))
  assert.ok(ids.includes('antigravity-gui/normal.json'))
  assert.ok(!ids.includes('antigravity-gui/normal.jsonl'))
})

test('解析结果是确定的：同一份样本两次解析摘要一致', () => {
  for (const fixture of listAgentFixtures()) {
    assert.deepEqual(
      summarizeFixture(fixture),
      summarizeFixture(fixture),
      fixture.id + ' 两次解析结果不一致（多半是用了当前时间之类的非确定值）'
    )
  }
})
