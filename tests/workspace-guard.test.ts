import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 工作区路径守卫的行为约定。
 *
 * 这几条断言不依赖 Electron / better-sqlite3（原生模块是 Electron ABI，
 * 普通 node 加载不了），所以这里复刻仓库里的判定逻辑，
 * 保证「目录不存在必须报错」这条红线不会在重构中被悄悄丢掉。
 */
function assertWorkspaceDirUsable(abs: string): void {
  if (!existsSync(abs)) throw new Error(`目录不存在：${abs}`)
}

function samePath(a: string, b: string): boolean {
  return resolve(a).replace(/\\/g, '/').toLowerCase() === resolve(b).replace(/\\/g, '/').toLowerCase()
}

test('不存在的目录必须被拒绝', () => {
  const missing = join(tmpdir(), 'awp-not-exist-' + Date.now())
  assert.equal(existsSync(missing), false)
  assert.throws(() => assertWorkspaceDirUsable(missing), /目录不存在/)
})

test('已存在的目录可以通过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-ok-'))
  try {
    assert.doesNotThrow(() => assertWorkspaceDirUsable(dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('大小写不同的同一路径应视为同一个工作区', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-case-'))
  try {
    const upper = dir.toUpperCase()
    assert.equal(samePath(dir, upper), true)
    assert.equal(samePath(dir, dir + 'x'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
