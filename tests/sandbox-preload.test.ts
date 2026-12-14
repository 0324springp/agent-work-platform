import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CORE_DIR = fileURLToPath(new URL('../packages/core/src/', import.meta.url))
const PRELOAD = fileURLToPath(new URL('../apps/desktop/src/preload/index.ts', import.meta.url))

/** 去掉注释：注释里会提到 import / require 字样，不能拿来做断言 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

const channelsSource = stripComments(readFileSync(CORE_DIR + 'channels.ts', 'utf8'))
const preloadSource = stripComments(readFileSync(PRELOAD, 'utf8'))

test('通道常量模块是零依赖的（sandbox 下 preload 只能 require 内置模块）', () => {
  assert.equal(
    /^\s*import\s/m.test(channelsSource),
    false,
    'channels.ts 里出现了 import —— preload 会被拖进运行时依赖'
  )
  assert.equal(
    /require\(/.test(channelsSource),
    false,
    'channels.ts 里出现了 require —— sandbox 下会直接抛错'
  )
})

test('preload 只从零依赖模块取通道常量', () => {
  assert.ok(
    preloadSource.includes("from '@awp/core/channels'"),
    'preload 没有从 @awp/core/channels 取通道常量'
  )
  // 根入口 @awp/core 依赖 zod，只能以 import type 的形式出现
  const lines = preloadSource.split('\n')
  const rootStatements: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes("from '@awp/core'")) continue
    // 往上找这条 import 语句的开头
    let start = index
    while (start > 0 && !lines[start].trimStart().startsWith('import ')) start -= 1
    rootStatements.push(lines.slice(start, index + 1).join('\n'))
  }
  assert.ok(rootStatements.length > 0, 'preload 没有从 @awp/core 取类型')
  for (const statement of rootStatements) {
    assert.ok(
      statement.trimStart().startsWith('import type'),
      'preload 对 @awp/core 根入口做了运行时 import：' + statement.slice(0, 60)
    )
  }
})

test('preload 不引入任何 node 内建模块', () => {
  const runtimeLines = preloadSource
    .split('\n')
    .filter((line) => /from 'node:/.test(line))
    .filter((line) => !line.trimStart().startsWith('import type'))
  assert.deepEqual(runtimeLines, [])
})
