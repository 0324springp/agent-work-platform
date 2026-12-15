import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  describeGithubAssetName,
  isGithubSafeAssetName,
  resolveGithubAssetName
} from '../scripts/lib/github-asset-name.mjs'

/**
 * GitHub Release 资产名规范化规则的行为约定。
 *
 * 规则本身来自平台侧 sanitize_file_name，依据见 scripts/lib/github-asset-name.mjs 顶部：
 *   - https://github.com/cli/cli/issues/7024#issuecomment-1473622969（GitHub CLI 维护者转述）
 *   - https://github.com/cli/cli/issues/10585（GitHub 员工确认空白字符会被替换）
 *   - 本仓库 v0.2.0 实测：空格 → 点
 */

test('空格会被换成点（0.2.0 实测记录）', () => {
  // v0.2.0 发布（workflow run 49456964686）：本地 "AgentWorkPlatform Setup 0.2.0.exe"
  // 上传后线上是 "AgentWorkPlatform.Setup.0.2.0.exe"（gh release view v0.2.0 --json assets 可查）
  const resolved = resolveGithubAssetName('AgentWorkPlatform Setup 0.2.0.exe')
  assert.equal(resolved.name, 'AgentWorkPlatform.Setup.0.2.0.exe')
  assert.equal(resolved.transliterated, false)
})

test('带空格的 .sha256 同样会被换成点（0.2.0 实测记录）', () => {
  // 0.2.0 线上资产："AgentWorkPlatform.Setup.0.2.0.exe.sha256"
  const resolved = resolveGithubAssetName('AgentWorkPlatform Setup 0.2.0.exe.sha256')
  assert.equal(resolved.name, 'AgentWorkPlatform.Setup.0.2.0.exe.sha256')
})

test('不含非法字符的名字原样保留', () => {
  for (const name of [
    'AgentWorkPlatform-0.2.0-Setup.exe',
    'AgentWorkPlatform-0.2.0-Setup.exe.blockmap',
    'AgentWorkPlatform-0.2.0-Setup.exe.sha256',
    'latest.yml',
    'SHA256SUMS'
  ]) {
    const resolved = resolveGithubAssetName(name)
    assert.equal(resolved.name, name, name)
    assert.equal(isGithubSafeAssetName(name), true, name)
  }
})

test('白名单之外的整段字符换成单个点', () => {
  assert.equal(resolveGithubAssetName('a b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a  b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a/b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a,b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a(b)').name, 'a.b')
})

test('白名单里的字符原样保留（- _ + @）', () => {
  assert.equal(resolveGithubAssetName('a-b_c+d@e').name, 'a-b_c+d@e')
})

test('连续的点合并成一个点（GitHub 不允许连续的 "."）', () => {
  assert.equal(resolveGithubAssetName('a..b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a...b').name, 'a.b')
  assert.equal(resolveGithubAssetName('a. .b').name, 'a.b')
})

test('去掉首尾的点；以点开头的名字加 default. 前缀', () => {
  assert.equal(resolveGithubAssetName('foo.').name, 'foo')
  assert.equal(resolveGithubAssetName('.foo').name, 'default.foo')
  assert.equal(resolveGithubAssetName('..foo').name, 'default.foo')
})

test('非 ASCII 文件名推不出来（平台会转写，本实现不镜像）', () => {
  const resolved = resolveGithubAssetName('安装包 Setup 0.2.0.exe')
  assert.equal(resolved.transliterated, true)
  assert.equal(resolved.name, null)
  assert.equal(isGithubSafeAssetName('安装包 Setup 0.2.0.exe'), false)
  assert.match(resolved.notes.join(''), /转写/)
})

test('含空格的名字被判定为不安全（会与 latest.yml 里的名字对不上）', () => {
  assert.equal(isGithubSafeAssetName('AgentWorkPlatform Setup 0.2.0.exe'), false)
  assert.equal(isGithubSafeAssetName('AgentWorkPlatform-0.2.0-Setup.exe'), true)
})

test('describeGithubAssetName 把改名前后的名字都写出来', () => {
  assert.match(
    describeGithubAssetName('AgentWorkPlatform Setup 0.2.0.exe'),
    /AgentWorkPlatform Setup 0\.2\.0\.exe → AgentWorkPlatform\.Setup\.0\.2\.0\.exe/
  )
  assert.match(describeGithubAssetName('latest.yml'), /原样保留/)
})
