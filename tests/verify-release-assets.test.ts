import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readArtifactName } from '../scripts/lib/artifact-name.mjs'

/**
 * 发布资产名一致性门禁（scripts/verify-release-assets.mjs）的行为约定。
 *
 * 要守住的不变式：上传后的真实资产名 == latest.yml 里的 path / files[].url，
 * 且 latest.yml / SHA256SUMS 里提到的每个文件都能在 Release 资产清单里找到。
 *
 * 用例不依赖真实安装包：脚本只读文件系统，用临时目录复刻一份「产物齐全」的结构即可。
 */
const root = resolve(import.meta.dirname, '..')
const script = join(root, 'scripts', 'verify-release-assets.mjs')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const installerName = await readArtifactName(root, version)

interface Fixture {
  dir: string
  installer: string
  blockmap: string
  sha256File: string
  latestYml: string
  sha256Sums: string
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function createFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'awp-assets-'))
  const installer = join(dir, installerName)
  const blockmap = join(dir, `${installerName}.blockmap`)
  const sha256File = join(dir, `${installerName}.sha256`)
  const latestYml = join(dir, 'latest.yml')
  const sha256Sums = join(dir, 'SHA256SUMS')

  writeFileSync(installer, 'installer-bytes')
  writeFileSync(blockmap, 'blockmap-bytes')

  // 单文件校验：内容里的文件名必须是**安装包的资产名**（不是 .sha256 自己的名字）
  writeFileSync(sha256File, `${sha256Of('installer-bytes')}  ${installerName}\n`, 'utf8')

  writeFileSync(
    latestYml,
    [
      `version: ${version}`,
      'files:',
      `  - url: ${installerName}`,
      `    sha512: ${sha256Of('installer-bytes')}`,
      '    size: 14',
      `path: ${installerName}`,
      `sha512: ${sha256Of('installer-bytes')}`,
      "releaseDate: '2026-01-01T00:00:00.000Z'",
      ''
    ].join('\n'),
    'utf8'
  )

  // 合并校验表：只列真正会发布的资产
  const sums = [
    [installerName, 'installer-bytes'],
    [`${installerName}.blockmap`, 'blockmap-bytes'],
    [`${installerName}.sha256`, sha256Of('installer-bytes')],
    ['latest.yml', '']
  ]
  writeFileSync(
    sha256Sums,
    sums.map(([name, content]) => `${sha256Of(content)}  ${name}`).join('\n') + '\n',
    'utf8'
  )

  return { dir, installer, blockmap, sha256File, latestYml, sha256Sums }
}

function runVerify(releaseDir: string, extraArgs: string[] = []): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    [script, '--release-dir', releaseDir, '--version', version, ...extraArgs],
    { cwd: root, encoding: 'utf8' }
  )
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

test('产物齐全且名字一致时退出码为 0', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /逐字一致/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('latest.yml 的 path 与安装包名不一致时退出码为 3（拦住发布）', () => {
  const fixture = createFixture()
  try {
    const yml = readFileSync(fixture.latestYml, 'utf8').replace(
      `path: ${installerName}`,
      'path: AgentWorkPlatform Setup 0.2.0.exe'
    )
    writeFileSync(fixture.latestYml, yml, 'utf8')
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /latest\.yml path/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('latest.yml 的 files[].url 与安装包名不一致时退出码为 3', () => {
  const fixture = createFixture()
  try {
    const yml = readFileSync(fixture.latestYml, 'utf8').replace(
      `  - url: ${installerName}`,
      '  - url: AgentWorkPlatform.Setup.0.2.0.exe'
    )
    writeFileSync(fixture.latestYml, yml, 'utf8')
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /files\[\]\.url/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('单文件 .sha256 里写成自己的名字（而不是安装包名）时退出码为 3', () => {
  const fixture = createFixture()
  try {
    writeFileSync(
      fixture.sha256File,
      `${sha256Of('installer-bytes')}  ${installerName}.sha256\n`,
      'utf8'
    )
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /安装包 \.sha256 文件名/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('SHA256SUMS 列了不发布的文件时退出码为 3', () => {
  const fixture = createFixture()
  try {
    const sums = readFileSync(fixture.sha256Sums, 'utf8')
    writeFileSync(
      fixture.sha256Sums,
      `${sha256Of('debug')}  builder-debug.yml\n${sums}`,
      'utf8'
    )
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /多列了不发布的文件/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('SHA256SUMS 漏列 blockmap 时退出码为 3', () => {
  const fixture = createFixture()
  try {
    const lines = readFileSync(fixture.sha256Sums, 'utf8')
      .split('\n')
      .filter((line) => line.trim() && !line.endsWith(`.blockmap`))
    writeFileSync(fixture.sha256Sums, lines.join('\n') + '\n', 'utf8')
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /漏列了/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('缺少 blockmap（差分更新要用）时退出码为 3', () => {
  const fixture = createFixture()
  try {
    rmSync(fixture.blockmap)
    const result = runVerify(fixture.dir)
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /产物存在/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('线上资产名与期望不一致时退出码为 3（发布停在草稿态）', () => {
  const fixture = createFixture()
  try {
    const assetsFile = join(fixture.dir, 'remote-assets.json')
    writeFileSync(
      assetsFile,
      JSON.stringify({
        assets: [
          { name: 'AgentWorkPlatform.Setup.0.2.0.exe' },
          { name: `${installerName}.sha256` },
          { name: 'latest.yml' },
          { name: 'SHA256SUMS' }
        ]
      }),
      'utf8'
    )
    const result = runVerify(fixture.dir, ['--online', '--assets-file', assetsFile])
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /线上资产/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('线上资产名与期望逐字一致时退出码为 0', () => {
  const fixture = createFixture()
  try {
    const assetsFile = join(fixture.dir, 'remote-assets.json')
    writeFileSync(
      assetsFile,
      JSON.stringify({
        assets: [
          { name: installerName },
          { name: `${installerName}.blockmap` },
          { name: `${installerName}.sha256` },
          { name: 'latest.yml' },
          { name: 'SHA256SUMS' }
        ]
      }),
      'utf8'
    )
    const result = runVerify(fixture.dir, ['--online', '--assets-file', assetsFile])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /逐字一致/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('--list 列出全部 5 个要发布的资产', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, ['--list'])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const lines = result.stdout.split(/\r?\n/).filter((line) => line.trim())
    assert.equal(lines.length, 5)
    assert.ok(lines.includes(join(fixture.dir, installerName)) || lines.some((line) => line.endsWith(installerName)))
    assert.ok(lines.some((line) => line.endsWith('latest.yml')))
    assert.ok(lines.some((line) => line.endsWith('SHA256SUMS')))
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('产物名含空格时退出码为 3（平台会改名，与 latest.yml 对不上）', () => {
  // 回归用例：0.2.0 就是因为产物名带空格，上传后被平台改名，自动更新 404。
  const dir = mkdtempSync(join(tmpdir(), 'awp-assets-space-'))
  try {
    const spaced = 'AgentWorkPlatform Setup 0.2.0.exe'
    writeFileSync(join(dir, spaced), 'installer-bytes')
    writeFileSync(join(dir, `${spaced}.blockmap`), 'blockmap-bytes')
    writeFileSync(join(dir, `${spaced}.sha256`), `${sha256Of('installer-bytes')}  ${spaced}\n`, 'utf8')
    writeFileSync(
      join(dir, 'latest.yml'),
      [`version: ${version}`, 'files:', `  - url: ${spaced}`, `path: ${spaced}`, ''].join('\n'),
      'utf8'
    )
    writeFileSync(
      join(dir, 'SHA256SUMS'),
      `${sha256Of('installer-bytes')}  ${spaced}\n`,
      'utf8'
    )
    const result = runVerify(dir, ['--artifact-name', spaced])
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /资产名安全/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
