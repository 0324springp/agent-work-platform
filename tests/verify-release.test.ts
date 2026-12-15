import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readArtifactName } from '../scripts/lib/artifact-name.mjs'
import { readProductName } from '../scripts/lib/product-name.mjs'

/**
 * 发布产物自检脚本（scripts/verify-release.mjs）的行为约定。
 *
 * 这里不依赖真实安装包：脚本只读文件系统，所以用一份临时目录复刻「产物齐全」的
 * 目录结构，就能把四种判定跑实：
 *   产物齐全 + 允许未签名 → 0
 *   产物缺失             → 2
 *   未签名（未放行）     → 5
 */
const root = resolve(import.meta.dirname, '..')
const script = join(root, 'scripts', 'verify-release.mjs')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const product = 'AgentWorkPlatform'
// 产物名以 electron-builder 的 artifactName 为准（与发版链上其它脚本同源）
const installerName = await readArtifactName(root, version)
const MIN_INSTALLER_BYTES = 50 * 1024 * 1024

/**
 * 宿主签名校验器的两种坏法：
 *   1. 调用失败但工具在（CI runner 上的形态：powershell 调 Get-AuthenticodeSignature 非零退出）
 *      —— 用 node 本体冒充：它拿到 -NoProfile 这类参数必然非零退出
 *   2. 工具压根不存在
 * 两种情况下脚本都必须把未签名产物认成「未签名」，而不是「问不到状态」。
 *
 * 用例默认用 PROBE_MISSING：判定只走 PE 内嵌签名表，与宿主有没有 PowerShell 无关。
 */
const PROBE_CALL_FAILS = process.execPath
const PROBE_MISSING = 'awp-no-such-signature-probe'

function writeFileWithSize(file: string, size: number): void {
  mkdirSync(dirname(file), { recursive: true })
  const fd = openSync(file, 'w')
  try {
    writeSync(fd, Buffer.alloc(Math.min(size, 4096)))
    if (size > 4096) ftruncateSync(fd, size)
  } finally {
    closeSync(fd)
  }
}

/**
 * 造一个带合法 PE 头（machine = x64）的 exe。
 * 脚本靠 PE 头判定架构，Get-AuthenticodeSignature 也只有拿到合法 PE 才会
 * 报「NotSigned」而不是「UnknownError」——否则测不出未签名这条分支。
 */
function writePeX64(file: string, size = 2048): void {
  mkdirSync(dirname(file), { recursive: true })
  const buf = Buffer.alloc(1024)
  buf.write('MZ', 0, 'ascii')
  buf.writeUInt32LE(0x80, 0x3c)
  buf.write('PE\0\0', 0x80, 'ascii')
  buf.writeUInt16LE(0x8664, 0x84)
  buf.writeUInt16LE(0, 0x86)
  buf.writeUInt16LE(0xf0, 0x94)
  buf.writeUInt16LE(0x20b, 0x98)
  const fd = openSync(file, 'w')
  try {
    writeSync(fd, buf)
    ftruncateSync(fd, size)
  } finally {
    closeSync(fd)
  }
}

/**
 * 给 PE 造一个非空的内嵌签名表（Certificate Table），
 * 用来模拟「产物带签名，但宿主校验器不可用」——此时不能被当成未签名放行。
 * 数据目录第 4 项 = Certificate Table（文件偏移 + 长度）。
 */
function writeCertificateTable(file: string): void {
  const peOffset = 0x80
  const entry = peOffset + 24 + 112 + 4 * 8 // PE32+ 的数据目录从可选头 +112 开始
  const buf = Buffer.alloc(8)
  buf.writeUInt32LE(0x200, 0) // 签名表在文件里的偏移
  buf.writeUInt32LE(0x200, 4) // 签名表长度：非 0 ⇒ 有内嵌签名
  const fd = openSync(file, 'r+')
  try {
    writeSync(fd, buf, 0, buf.length, entry)
  } finally {
    closeSync(fd)
  }
}
interface Fixture {
  dir: string
  installer: string
  checksumFile: string
  latestYml: string
}

function createFixture(options: { embeddedSignature?: boolean } = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'awp-verify-'))
  const installer = join(dir, installerName)
  writePeX64(installer, MIN_INSTALLER_BYTES)
  // 内嵌签名表要写在算校验和之前：改了安装包字节，校验和与 latest.yml 才会跟着更新
  if (options.embeddedSignature) writeCertificateTable(installer)

  const unpacked = join(dir, 'win-unpacked')
  const resources = join(unpacked, 'resources')
  const nativeDir = join(resources, 'app.asar.unpacked', 'node_modules')
  writePeX64(join(unpacked, `${product}.exe`))
  // blockmap：NSIS 差分更新要用，必须随安装包一起产出
  writeFileSync(join(dir, `${installerName}.blockmap`), 'blockmap')
  writeFileWithSize(join(resources, 'app.asar'), 2048)
  writeFileWithSize(join(resources, 'agent-bridge.exe'), 2048)
  writeFileWithSize(join(nativeDir, 'better-sqlite3', 'prebuilds', 'win32-x64.node'), 2048)
  writeFileWithSize(join(nativeDir, 'node-pty', 'build', 'Release', 'conpty', 'conpty.dll'), 2048)
  writeFileWithSize(join(nativeDir, 'node-pty', 'build', 'Release', 'conpty', 'OpenConsole.exe'), 2048)

  const sha256 = createHash('sha256').update(readFileSync(installer)).digest('hex')
  const sha512 = createHash('sha512').update(readFileSync(installer)).digest('base64')
  const checksumFile = join(dir, `${installerName}.sha256`)
  writeFileSync(checksumFile, `${sha256}  ${installerName}\n`, 'utf8')

  const latestYml = join(dir, 'latest.yml')
  writeFileSync(
    latestYml,
    [
      `version: ${version}`,
      'files:',
      `  - url: ${installerName}`,
      `    sha512: ${sha512}`,
      `    size: ${MIN_INSTALLER_BYTES}`,
      `path: ${installerName}`,
      `sha512: ${sha512}`,
      "releaseDate: '2026-01-01T00:00:00.000Z'",
      ''
    ].join('\n'),
    'utf8'
  )

  return { dir, installer, checksumFile, latestYml }
}

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

/**
 * 签名相关的环境变量：子进程一律由用例自己决定，不继承宿主。
 *
 * 背景：release workflow 曾把 AWP_SIGNATURE_POLICY 放在 workflow 级 env，
 * runner 上每一步（包括 pnpm test）都带着它。子进程若继承宿主环境，
 * 「required 下未签名应判失败（退出码 5）」会被宿主上的 optional 覆盖成 0，
 * 0.2.0 的发版就是断在 Test 步骤上的。
 */
const SIGNATURE_ENV_KEYS = new Set([
  'awp_signature_policy',
  'awp_require_signature',
  'awp_allow_unsigned',
  'awp_signature_probe'
])

interface VerifyOptions {
  /** AWP_SIGNATURE_POLICY 的取值：required 未签名即失败 / optional 放行但记未满足项 */
  policy: 'required' | 'optional'
  /** AWP_ALLOW_UNSIGNED=1：旧开关，等价于 optional（放行未签名，退出码 0） */
  allowUnsigned?: boolean
  /** AWP_SIGNATURE_PROBE：宿主签名校验命令；不给则用脚本默认（powershell / pwsh） */
  probe?: string
}

/** 先清掉继承来的签名变量，再写入用例显式声明的值，保证子进程环境完全可预期 */
function buildVerifyEnv(options: VerifyOptions): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    // Windows 上环境变量名大小写不敏感，比对时统一小写
    if (SIGNATURE_ENV_KEYS.has(key.toLowerCase())) continue
    env[key] = value
  }
  env.AWP_SIGNATURE_POLICY = options.policy
  if (options.allowUnsigned) env.AWP_ALLOW_UNSIGNED = '1'
  if (options.probe) env.AWP_SIGNATURE_PROBE = options.probe
  return env
}

function runVerify(releaseDir: string, options: VerifyOptions): RunResult {
  const result = spawnSync(
    process.execPath,
    [script, '--release-dir', releaseDir, '--version', version, '--tag', `v${version}`],
    {
      cwd: root,
      encoding: 'utf8',
      env: buildVerifyEnv(options)
    }
  )
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

test('产物齐全且明确允许未签名时退出码为 0', () => {
  const fixture = createFixture()
  try {
    // required + AWP_ALLOW_UNSIGNED=1：旧开关等价于 optional，放行但仍记未满足项
    const result = runVerify(fixture.dir, {
      policy: 'required',
      allowUnsigned: true,
      probe: PROBE_MISSING
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stdout, /未满足项 1 项/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('缺少安装包时退出码为 2（产物缺失）', () => {
  const fixture = createFixture()
  try {
    rmSync(fixture.installer)
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_MISSING })
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stdout, /文件缺失/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('SHA-256 与校验文件不一致时退出码为 3', () => {
  const fixture = createFixture()
  try {
    writeFileSync(fixture.checksumFile, `${'0'.repeat(64)}  ${installerName}\n`, 'utf8')
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_MISSING })
    assert.equal(result.status, 3, result.stdout + result.stderr)
    assert.match(result.stdout, /不一致/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('latest.yml 版本与 tag 不一致时退出码为 4（元数据不一致）', () => {
  const fixture = createFixture()
  try {
    const yml = readFileSync(fixture.latestYml, 'utf8').replace(`version: ${version}`, 'version: 9.9.9')
    writeFileSync(fixture.latestYml, yml, 'utf8')
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_MISSING })
    assert.equal(result.status, 4, result.stdout + result.stderr)
    assert.match(result.stdout, /latest\.yml 版本/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('未签名且未放行时退出码为 5（签名未满足）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_MISSING })
    assert.equal(result.status, 5, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stderr, /签名未满足/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('宿主签名校验器调用失败时，未签名产物仍被判定为未签名（放行后退出码为 0）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, {
      policy: 'required',
      allowUnsigned: true,
      probe: PROBE_CALL_FAILS
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stdout, /未满足项 1 项/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('宿主签名校验器调用失败时，未签名产物仍按 required 判失败（退出码 5）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_CALL_FAILS })
    assert.equal(result.status, 5, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stderr, /签名未满足/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('宿主签名校验器不存在时，未签名产物仍被判定为未签名（放行后退出码为 0）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, {
      policy: 'required',
      allowUnsigned: true,
      probe: PROBE_MISSING
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stdout, /未满足项 1 项/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('产物含内嵌签名但校验器不可用时，不能当成未签名放行（fail-closed）', () => {
  const fixture = createFixture({ embeddedSignature: true })
  try {
    const result = runVerify(fixture.dir, {
      policy: 'required',
      allowUnsigned: true,
      probe: PROBE_CALL_FAILS
    })
    assert.equal(result.status, 5, result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout, /未签名/)
    assert.match(result.stdout, /签名/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

/**
 * AWP_SIGNATURE_POLICY=optional：未签名产物放行（退出码 0），但仍记为未满足项。
 * 这条与「AWP_ALLOW_UNSIGNED=1」是两条独立的放行路径，都要覆盖。
 */
test('签名策略为 optional 时未签名产物放行（退出码 0，仍记未满足项）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, { policy: 'optional', probe: PROBE_MISSING })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stdout, /未满足项 1 项/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

/**
 * 不指定 AWP_SIGNATURE_PROBE 时走脚本默认探测（powershell / pwsh）：
 * 宿主校验器可用或不可用，都不改变「这份产物没有签名」这个事实，
 * required 语义下必须判失败（退出码 5）。
 */
test('使用默认宿主校验器时，required 下未签名产物仍判失败（退出码 5）', () => {
  const fixture = createFixture()
  try {
    const result = runVerify(fixture.dir, { policy: 'required' })
    assert.equal(result.status, 5, result.stdout + result.stderr)
    assert.match(result.stdout, /签名/)
    assert.match(result.stderr, /签名未满足/)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

/**
 * 回归用例：0.2.0 发版断在 Test 步骤的根因就是宿主环境泄漏。
 * release workflow 把 AWP_SIGNATURE_POLICY 放在 workflow 级 env，runner 上的
 * pnpm test 带着 optional；子进程必须与宿主隔离，否则「required 下未签名
 * 应判失败」的用例会拿到 0。这里把三种签名变量都污染一遍来守住这条线。
 */
test('宿主环境里的签名变量不会渗进子进程（required 语义仍为退出码 5）', () => {
  const fixture = createFixture()
  const snapshot = {
    policy: process.env.AWP_SIGNATURE_POLICY,
    allow: process.env.AWP_ALLOW_UNSIGNED,
    require: process.env.AWP_REQUIRE_SIGNATURE
  }
  try {
    process.env.AWP_SIGNATURE_POLICY = 'optional'
    process.env.AWP_ALLOW_UNSIGNED = '1'
    process.env.AWP_REQUIRE_SIGNATURE = '0'
    const result = runVerify(fixture.dir, { policy: 'required', probe: PROBE_MISSING })
    assert.equal(result.status, 5, result.stdout + result.stderr)
    assert.match(result.stdout, /未签名/)
    assert.match(result.stderr, /签名未满足/)
  } finally {
    if (snapshot.policy === undefined) delete process.env.AWP_SIGNATURE_POLICY
    else process.env.AWP_SIGNATURE_POLICY = snapshot.policy
    if (snapshot.allow === undefined) delete process.env.AWP_ALLOW_UNSIGNED
    else process.env.AWP_ALLOW_UNSIGNED = snapshot.allow
    if (snapshot.require === undefined) delete process.env.AWP_REQUIRE_SIGNATURE
    else process.env.AWP_REQUIRE_SIGNATURE = snapshot.require
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

/**
 * 产品名取自 electron-builder 的现行配置：配置从 yml 迁到 config.mjs 之后，
 * 解析不能再指向已删除的 yml（否则会静默回落到默认名，按旧名字去找产物）。
 */
test('产品名按 electron-builder 现行配置解析（config.mjs 优先于已删除的 yml）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-product-'))
  try {
    const desktop = join(dir, 'apps', 'desktop')
    mkdirSync(desktop, { recursive: true })
    writeFileSync(
      join(desktop, 'electron-builder.config.mjs'),
      "export default {\n  productName: 'FromMjs',\n}\n",
      'utf8'
    )
    writeFileSync(join(desktop, 'electron-builder.yml'), 'productName: FromYml\n', 'utf8')
    assert.equal(readProductName(dir), 'FromMjs')

    // 只剩旧 yml 时仍能解析（向后兼容）
    rmSync(join(desktop, 'electron-builder.config.mjs'))
    assert.equal(readProductName(dir), 'FromYml')

    // 两种都没有才回落到默认名
    rmSync(join(desktop, 'electron-builder.yml'))
    assert.equal(readProductName(dir), 'AgentWorkPlatform')

    // 仓库里的现行配置解析出的名字，就是安装包文件名里用的那个
    assert.equal(readProductName(root), product)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
