#!/usr/bin/env node
/**
 * 显式更新解析样本的基线文件。
 *
 * 为什么单独一条命令：基线是「上游格式没变时解析结果应该一样」的契约。
 * 如果测试自己就能接受新结果，那基线就永远追不上代码，等于没有基线。
 * 所以规则是：**测试只比对，不写**；改了 parser 后想更新基线，必须显式跑这条命令，
 * 并且在提交里同时看到基线 diff，人工确认变化是预期的。
 *
 * 用法：
 *   pnpm test:baselines
 *   pnpm test:baselines -- --check     只比对不写入（CI 用）
 */
import { writeFileSync } from 'node:fs'
import {
  BASELINE_FILE,
  listAgentFixtures,
  readBaseline,
  summarizeFixture
} from '../tests/parser-fixtures.ts'

const checkOnly = process.argv.includes('--check')
const fixtures = listAgentFixtures()
const next = { fixtures: {} }
for (const fixture of fixtures) {
  next.fixtures[fixture.id] = summarizeFixture(fixture)
}

const sorted = { fixtures: {} }
for (const id of Object.keys(next.fixtures).sort()) {
  sorted.fixtures[id] = next.fixtures[id]
}
const text = JSON.stringify(sorted, null, 2) + '\n'

if (checkOnly) {
  const current = readBaseline()
  const same = JSON.stringify(current, null, 2) + '\n' === text
  console.log(same ? '基线与当前解析结果一致。' : '基线与当前解析结果不一致，请跑 pnpm test:baselines 更新。')
  process.exit(same ? 0 : 1)
}

writeFileSync(BASELINE_FILE, text)
console.log('已更新基线：' + BASELINE_FILE)
console.log('样本数：' + fixtures.length)
