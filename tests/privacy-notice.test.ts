import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PRIVACY_COPY, archiveSourcePatterns } from '../packages/core/src/privacy'
import type { AgentManifest } from '../packages/core/src/types'

/**
 * P2-6：PRIVACY.md 与产品内告知必须是同一套说法。
 *
 * 这组用例把「文档漂移」变成可执行的门禁：
 * - 规范文案在 packages/core/src/privacy.ts，产品内两个入口都引用它；
 * - PRIVACY.md 必须逐字包含同样的句子；
 * - PRIVACY.md 里的读取清单必须逐条等于 manifest 的 discover 配置。
 * 任何一边改了而另一边没改，这组用例就会红。
 */

const PRIVACY_MD = readFileSync(fileURLToPath(new URL('../PRIVACY.md', import.meta.url)), 'utf8')

const AGENTS_DIR = fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))
const MANIFESTS: AgentManifest[] = readdirSync(AGENTS_DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(AGENTS_DIR + name, 'utf8')) as AgentManifest)

test('PRIVACY.md 逐字包含产品内告知的全部规范文案', () => {
  const entries = Object.entries(PRIVACY_COPY)
  for (const [key, value] of entries) {
    assert.ok(
      PRIVACY_MD.includes(value),
      'PRIVACY.md 缺少与产品内一致的文案：' + key + '\n期望：' + value
    )
  }
})

test('PRIVACY.md 的读取清单与 manifest 的 discover 配置逐条一致', () => {
  const patterns = archiveSourcePatterns(MANIFESTS)
  assert.ok(patterns.length >= 10, '读取清单不应少于 10 条')
  for (const item of patterns) {
    assert.ok(
      PRIVACY_MD.includes(item.pattern),
      'PRIVACY.md 缺少 manifest 登记的读取模式：' + item.pattern
    )
  }
})

test('PRIVACY.md 如实写明默认关闭与唯一出网请求', () => {
  // 默认关
  assert.ok(PRIVACY_MD.includes('默认关'))
  assert.ok(PRIVACY_MD.includes('关闭'))
  // 唯一出网请求写清楚
  assert.ok(PRIVACY_MD.includes('自动更新检查'))
  assert.ok(PRIVACY_MD.includes('不带任何本机数据'))
})

test('PRIVACY.md 不出现「完全离线」「绝对安全」这类过度承诺', () => {
  for (const forbidden of ['完全离线', '绝对安全', '绝对不会', '保证不外传']) {
    assert.ok(
      !PRIVACY_MD.includes(forbidden),
      'PRIVACY.md 出现过度承诺式表述：' + forbidden
    )
  }
})

test('PRIVACY.md 写明关闭后会发生什么（清空 + 入口可达）', () => {
  assert.ok(PRIVACY_MD.includes('会被清空'))
  assert.ok(PRIVACY_MD.includes('设置 → 隐私'))
})
