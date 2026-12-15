#!/usr/bin/env node
/**
 * 发布产物自检：判定一份 Windows 发布产物是否「可发布」。
 *
 * 零第三方依赖，只读文件系统，不改动任何产物。
 *
 * 检查项：
 *   1. 产物存在      安装包 / blockmap / SHA-256 校验文件 / latest.yml / 解包目录与原生依赖
 *   2. 校验和一致    安装包 SHA-256 与 .sha256 文件一致；latest.yml 的 sha512 与实物一致
 *   3. 元数据一致    latest.yml 的 version 与 tag / package.json 一致；
 *                    path / files[].url 与安装包文件名一致；产物名是 GitHub 原样保留的名字
 *   4. 架构匹配      解包主程序是 PE 头，机器类型与配置的架构一致；安装包文件名符合命名规则
 *   5. 签名状态      有证书必须 Valid；无证书明确报「未签名」并以非零退出码标为未满足项
 *
 * 用法：
 *   pnpm verify:release
 *   node scripts/verify-release.mjs --release-dir release --version 0.2.0 --tag v0.2.0
 *
 * 环境变量：
 *   AWP_RELEASE_DIR=<目录>       产物目录，默认 release/
 *   AWP_RELEASE_VERSION=<版本>   期望版本，默认取 tag / 根 package.json
 *   AWP_RELEASE_TAG=<tag>        期望 tag，默认取 GITHUB_REF_NAME
 *   AWP_SIGNATURE_POLICY=required|optional  签名门禁策略，默认 required（未签名即失败）
 *   AWP_REQUIRE_SIGNATURE=0      旧开关：仅在未设置 AWP_SIGNATURE_POLICY 时等价于 optional
 *   AWP_ALLOW_UNSIGNED=1         旧开关：等价于 optional（即使策略是 required），
 *                                仍打印未满足项，退出码 0
 *   AWP_SIGNATURE_PROBE=<命令>   指定用于询问操作系统签名状态的命令
 *                              （默认依次尝试 powershell / pwsh；两者都不可用时
 *                               按 PE 内嵌签名表判定「有没有签名」）
 *
 * 退出码（便于 CI 判定失败原因）：
 *   0 全部通过
 *   1 用法错误
 *   2 产物缺失
 *   3 校验和不符
 *   4 元数据不一致（版本 / tag / 架构 / 文件名）
 *   5 签名未满足（未签名或签名无效）
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArtifactName } from './lib/artifact-name.mjs'
import { isGithubSafeAssetName, resolveGithubAssetName } from './lib/github-asset-name.mjs'
import { readProductName } from './lib/product-name.mjs'
import { readPeInfo, readSignatureStatus } from './lib/signature-status.mjs'
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/* ----------------------------- 参数与配置 ----------------------------- */

const EXIT = {
  OK: 0,
  USAGE: 1,
  MISSING: 2,
  CHECKSUM: 3,
  METADATA: 4,
  SIGNATURE: 5
}

/** 失败类别 → 退出码；多个失败同时出现时按此顺序取第一个 */
const CLASS_EXIT = {
  missing: EXIT.MISSING,
  checksum: EXIT.CHECKSUM,
  metadata: EXIT.METADATA,
  signature: EXIT.SIGNATURE
}

function parseArgs(argv) {
  const args = { releaseDir: null, version: null, tag: null, product: null, arch: null }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    switch (key) {
      case '--release-dir':
      case '--version':
      case '--tag':
      case '--product':
      case '--arch':
        if (!value || value.startsWith('--')) {
          console.error(`参数 ${key} 缺少取值`)
          process.exit(EXIT.USAGE)
        }
        args[key.replace('--', '').replace('-', '')] = value
        i += 1
        break
      case '--help':
      case '-h':
        console.log('用法：node scripts/verify-release.mjs [--release-dir <目录>] [--version <版本>] [--tag <tag>] [--product <名称>] [--arch <架构>]')
        process.exit(EXIT.OK)
      default:
        console.error(`未知参数：${key}`)
        process.exit(EXIT.USAGE)
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

const releaseDir = resolve(root, args.releasedir || process.env.AWP_RELEASE_DIR || 'release')
const tag = args.tag || process.env.AWP_RELEASE_TAG || process.env.GITHUB_REF_NAME || ''
const pkgVersion = pkg.version
const expectedVersion = args.version || process.env.AWP_RELEASE_VERSION || (tag ? tag.replace(/^v/, '') : pkgVersion)
const expectedArch = args.arch || 'x64'
/**
 * 签名策略（按优先级从高到低）：
 *   1. AWP_SIGNATURE_POLICY=required|optional   主开关；未设置时默认 required
 *   2. AWP_REQUIRE_SIGNATURE=0                  旧开关：仅在第 1 项未设置时等价于 optional
 *   3. AWP_ALLOW_UNSIGNED=1                     旧开关：等价于 optional，且不受第 1 项约束
 *   策略取值不认识时一律按 required 处理（fail-closed：宁可拦住发布，也不误放行）。
 *
 * 判定结果：
 *   required（默认）未签名 → FAIL，退出码 5
 *   optional           未签名 → 记为未满足项并明确打印，退出码 0
 */
const signaturePolicy = (
  process.env.AWP_SIGNATURE_POLICY ||
  (process.env.AWP_REQUIRE_SIGNATURE === '0' ? 'optional' : 'required')
).toLowerCase()
const allowUnsignedBySwitch = process.env.AWP_ALLOW_UNSIGNED === '1'
const allowUnsigned = signaturePolicy === 'optional' || allowUnsignedBySwitch
/** 放行来源要如实写进输出：是主开关放行的，还是靠 AWP_ALLOW_UNSIGNED=1 兜的 */
const allowUnsignedReason =
  signaturePolicy === 'optional'
    ? 'AWP_SIGNATURE_POLICY=optional'
    : allowUnsignedBySwitch
      ? 'AWP_ALLOW_UNSIGNED=1'
      : ''

/** 产品名以 electron-builder 配置为准，解析不到时回落到仓库里的默认值 */
const product = args.product || readProductName(root)
/**
 * 安装包文件名以 electron-builder 的 artifactName 为准（scripts/lib/artifact-name.mjs）。
 * 产物名、latest.yml 的 path / files[].url、.sha256、SHA256SUMS 全都按这一个名字走。
 */
const installerName = await readArtifactName(root, expectedVersion, { productName: product })
const installer = join(releaseDir, installerName)
const checksumFile = join(releaseDir, `${installerName}.sha256`)
const latestYml = join(releaseDir, 'latest.yml')
const unpacked = join(releaseDir, 'win-unpacked')
const resources = join(unpacked, 'resources')
const nativeDir = join(resources, 'app.asar.unpacked', 'node_modules')

/* ------------------------------ 工具函数 ------------------------------ */

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function sha512Base64(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64')
}

/** 读 PE 头的机器类型：0x8664=x64 / 0x14c=x86 / 0xAA64=arm64 */
function readPeMachine(file) {
  return readPeInfo(file)?.machine ?? null
}

const PE_MACHINE = {
  0x8664: 'x64',
  0x14c: 'x86',
  0xaa64: 'arm64'
}

/* -------------------------------- 检查 -------------------------------- */

const results = []

function record(name, status, detail, failClass) {
  results.push({ name, status, detail, failClass })
}

function checkFile(name, path, min, failClass = 'missing') {
  if (!existsSync(path)) {
    record(name, 'FAIL', `文件缺失：${path}`, failClass)
    return false
  }
  const size = statSync(path).size
  if (min > 0 && size < min) {
    record(name, 'FAIL', `体积异常 ${formatSize(size)}（期望 ≥ ${formatSize(min)}）`, failClass)
    return false
  }
  record(name, 'PASS', formatSize(size))
  return true
}

// 1) 产物存在
const installerExists = checkFile('NSIS 安装包', installer, 50 * 1024 * 1024)
// blockmap 是 NSIS 差分更新的依据，必须随安装包一起发布
checkFile('NSIS 差分更新 blockmap', join(releaseDir, `${installerName}.blockmap`), 1)
checkFile('SHA-256 校验文件', checksumFile, 1)
checkFile('latest.yml（自动更新清单）', latestYml, 1)
checkFile('主程序 exe', join(unpacked, `${product}.exe`), 1024)
checkFile('应用包 app.asar', join(resources, 'app.asar'), 1024)
checkFile('Rust bridge', join(resources, 'agent-bridge.exe'), 1024)
checkFile(
  'better-sqlite3 (win32-x64)',
  join(nativeDir, 'better-sqlite3', 'prebuilds', 'win32-x64.node'),
  1024
)
checkFile(
  'node-pty ConPTY 运行时',
  join(nativeDir, 'node-pty', 'build', 'Release', 'conpty', 'conpty.dll'),
  1024
)
checkFile(
  'node-pty OpenConsole',
  join(nativeDir, 'node-pty', 'build', 'Release', 'conpty', 'OpenConsole.exe'),
  1024
)
checkFile('应用图标', join(root, 'apps', 'desktop', 'build', 'icon.ico'), 1024)

// 2) 校验和一致
if (installerExists) {
  const actualSha256 = sha256(installer)
  if (!existsSync(checksumFile)) {
    record('安装包 SHA-256 比对', 'FAIL', '缺少 .sha256 校验文件，无法比对', 'checksum')
  } else {
    const raw = readFileSync(checksumFile, 'utf8').trim()
    const line = raw.split(/\r?\n/).find((item) => item.trim().length > 0) ?? ''
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/)
    if (!match) {
      record('安装包 SHA-256 比对', 'FAIL', `校验文件格式无法解析：${raw.slice(0, 80)}`, 'checksum')
    } else {
      const [, expected, listedName] = match
      if (expected.toLowerCase() !== actualSha256) {
        record(
          '安装包 SHA-256 比对',
          'FAIL',
          `不一致：文件 ${actualSha256.slice(0, 16)}… / 校验文件 ${expected.toLowerCase().slice(0, 16)}…`,
          'checksum'
        )
      } else if (basename(listedName.trim()) !== installerName) {
        record(
          '安装包 SHA-256 比对',
          'FAIL',
          `校验文件指向的是 ${basename(listedName.trim())}，不是 ${installerName}`,
          'checksum'
        )
      } else {
        record('安装包 SHA-256 比对', 'PASS', actualSha256)
      }
    }
  }
}

// 3) 元数据一致：latest.yml 的版本 / 路径 / sha512
if (existsSync(latestYml) && installerExists) {
  const yml = readFileSync(latestYml, 'utf8')
  const ymlVersion = yml.match(/^version:\s*(.+)$/m)?.[1]?.trim()
  const ymlPath = yml.match(/^path:\s*(.+)$/m)?.[1]?.trim()
  const ymlSha512 = yml.match(/^sha512:\s*(.+)$/m)?.[1]?.trim()

  if (ymlVersion !== expectedVersion) {
    record(
      'latest.yml 版本',
      'FAIL',
      `latest.yml 写的是 ${ymlVersion ?? '（缺失）'}，期望 ${expectedVersion}`,
      'metadata'
    )
  } else {
    record('latest.yml 版本', 'PASS', ymlVersion)
  }

  if (ymlPath !== installerName) {
    record(
      'latest.yml 产物路径',
      'FAIL',
      `latest.yml 指向 ${ymlPath ?? '（缺失）'}，实际文件 ${installerName}`,
      'metadata'
    )
  } else {
    record('latest.yml 产物路径', 'PASS', ymlPath)
  }

  // files[].url 同样是 electron-updater 拼下载地址的依据，必须与 path 逐字一致
  const ymlUrls = [...yml.matchAll(/^\s*-\s*url:\s*(.+)$/gm)].map((match) =>
    match[1].trim().replace(/^['"]|['"]$/g, '')
  )
  const badUrl = ymlUrls.find((url) => url !== installerName)
  if (ymlUrls.length === 0) {
    record('latest.yml files[].url', 'FAIL', 'latest.yml 里没有 files[].url', 'metadata')
  } else if (badUrl !== undefined) {
    record(
      'latest.yml files[].url',
      'FAIL',
      `files[].url 里有 ${badUrl}，与产物名 ${installerName} 不一致（自动更新会下载错文件）`,
      'metadata'
    )
  } else {
    record('latest.yml files[].url', 'PASS', `${ymlUrls.length} 项，全部等于 ${installerName}`)
  }

  if (!ymlSha512) {
    record('latest.yml sha512', 'FAIL', 'latest.yml 缺少 sha512', 'checksum')
  } else {
    const actual = sha512Base64(installer)
    if (actual !== ymlSha512) {
      record('latest.yml sha512', 'FAIL', '与安装包实物不一致（自动更新会校验这一项）', 'checksum')
    } else {
      record('latest.yml sha512', 'PASS', '与安装包实物一致')
    }
  }

  if (tag) {
    const tagVersion = tag.replace(/^v/, '')
    if (tagVersion !== expectedVersion) {
      record(
        'tag 与版本对齐',
        'FAIL',
        `tag ${tag} 对应版本 ${tagVersion}，期望 ${expectedVersion}`,
        'metadata'
      )
    } else {
      record('tag 与版本对齐', 'PASS', `${tag} → ${expectedVersion}`)
    }
  }
} else if (!existsSync(latestYml)) {
  record('latest.yml 版本', 'FAIL', '缺少 latest.yml，自动更新通道无法工作', 'metadata')
}

// 版本与根 package.json 对齐（tag / 显式版本 / package.json 三者必须一致）
if (expectedVersion !== pkgVersion) {
  record(
    'package.json 版本',
    'FAIL',
    `期望版本 ${expectedVersion}，根 package.json 是 ${pkgVersion}`,
    'metadata'
  )
} else {
  record('package.json 版本', 'PASS', pkgVersion)
}

// 4) 架构与文件名匹配
const mainExe = join(unpacked, `${product}.exe`)
if (existsSync(mainExe)) {
  const machine = readPeMachine(mainExe)
  const actualArch = machine === null ? null : PE_MACHINE[machine]
  if (!actualArch) {
    record('主程序架构', 'FAIL', `无法解析 PE 机器类型（0x${(machine ?? 0).toString(16)}）`, 'metadata')
  } else if (actualArch !== expectedArch) {
    record('主程序架构', 'FAIL', `主程序是 ${actualArch}，配置要求 ${expectedArch}`, 'metadata')
  } else {
    record('主程序架构', 'PASS', `${actualArch}（PE machine 0x${machine.toString(16)}）`)
  }
}

const expectedName = installerName
if (basename(installer) === expectedName) {
  record('安装包命名', 'PASS', expectedName)
} else {
  record('安装包命名', 'FAIL', `文件名应为 ${expectedName}`, 'metadata')
}

/**
 * 产物名必须是 GitHub 原样保留的名字。
 *
 * GitHub 上传资产时会对文件名做规范化（平台侧 sanitize_file_name）：空格换成点。
 * 一旦名字被改写，线上资产名就和 latest.yml 里的 path / files[].url 对不上，
 * electron-updater 拼出来的下载地址就是 404（0.2.0 发布后人工补救过一次）。
 * 详见 scripts/lib/github-asset-name.mjs 顶部的依据说明。
 */
if (isGithubSafeAssetName(installerName)) {
  record('资产名 GitHub 安全', 'PASS', `${installerName}（上传后原样保留）`)
} else {
  const resolved = resolveGithubAssetName(installerName)
  record(
    '资产名 GitHub 安全',
    'FAIL',
    `上传后资产名会变成 ${resolved.name ?? '（推不出来）'}，与 latest.yml 里的名字不一致；` +
      '请把 apps/desktop/electron-builder.config.mjs 的 artifactName 改成不含空格等字符的名字',
    'metadata'
  )
}

// 5) 签名状态
async function checkSignature() {
  if (process.platform !== 'win32') {
    record('代码签名', 'SKIP', '非 Windows 平台，跳过')
    return
  }
  if (!existsSync(installer)) {
    record('代码签名', 'SKIP', '没有安装包，跳过')
    return
  }
  // 「有没有内嵌签名」由 PE 的 Certificate Table 判定，不依赖宿主工具；
  // 「签名是否有效」才问操作系统，校验器不可用时按前者兜底。
  // 详见 scripts/lib/signature-status.mjs。
  const signature = await readSignatureStatus(installer, {
    probeCommand: process.env.AWP_SIGNATURE_PROBE
  })

  if (signature.status === 'Valid') {
    record('代码签名', 'PASS', `${signature.subject || '已签名'}${signature.timestamp ? `（时间戳 ${signature.timestamp}）` : ''}`)
    return
  }
  if (signature.status === 'NotSigned') {
    const detail = allowUnsigned
      ? `未签名（未满足项，已按 ${allowUnsignedReason} 放行）：用户安装时仍会看到「未知发布者」`
      : '未签名：没有有效 Authenticode 签名，用户安装时会看到「未知发布者」'
    record(
      '代码签名',
      allowUnsigned ? 'UNMET' : 'FAIL',
      signature.note ? `${detail}（${signature.note}）` : detail,
      'signature'
    )
    return
  }
  const detail =
    signature.source === 'os'
      ? `签名状态 ${signature.status}${signature.subject ? `（${signature.subject}）` : ''}，要求 Valid`
      : `签名状态无法判定：${signature.note ?? signature.status}，要求 Valid`
  record('代码签名', 'FAIL', detail, 'signature')
}

await checkSignature()

/* -------------------------------- 汇总 -------------------------------- */

const failed = results.filter((item) => item.status === 'FAIL')
const unmet = results.filter((item) => item.status === 'UNMET')
const passed = results.filter((item) => item.status === 'PASS')

console.log(`\n发布产物自检 · ${product} ${expectedVersion}`)
console.log(`  产物目录  ${releaseDir}`)
console.log(`  期望 tag  ${tag || '（未提供）'}\n`)

const width = Math.max(...results.map((item) => item.name.length))
for (const item of results) {
  console.log(`  ${item.status.padEnd(5)}  ${item.name.padEnd(width)}  ${item.detail}`)
}

console.log(
  `\n通过 ${passed.length} 项，失败 ${failed.length} 项，未满足项 ${unmet.length} 项`
)

if (unmet.length > 0) {
  console.log('未满足项：')
  for (const item of unmet) console.log(`  - ${item.name}：${item.detail}`)
}

if (failed.length > 0) {
  console.error('\n未通过的项目：')
  for (const item of failed) console.error(`  - ${item.name}：${item.detail}`)
}

const failClasses = [...new Set(failed.map((item) => item.failClass).filter(Boolean))]
const exitCode = failClasses.length > 0 ? CLASS_EXIT[failClasses[0]] : EXIT.OK

const EXIT_MEANING = {
  [EXIT.OK]: '全部通过',
  [EXIT.USAGE]: '用法错误',
  [EXIT.MISSING]: '产物缺失',
  [EXIT.CHECKSUM]: '校验和不符',
  [EXIT.METADATA]: '元数据不一致',
  [EXIT.SIGNATURE]: '签名未满足'
}
console.log(`\n退出码 ${exitCode}（${EXIT_MEANING[exitCode]}）`)

if (exitCode === EXIT.SIGNATURE) {
  console.error(
    '签名未满足：产物未签名，或签名状态无法校验。\n' +
      '  · 要发布已签名版本：注入证书后执行 pnpm sign:release（见 CONTRIBUTING「发版流程」）。\n' +
      '  · 要明知名义下发布未签名版本：AWP_SIGNATURE_POLICY=optional（或 AWP_ALLOW_UNSIGNED=1）pnpm verify:release（仍会打印未满足项）。'
  )
} else if (exitCode !== EXIT.OK) {
  console.error('产物不满足发布条件，请按上面的失败项修正后重跑。')
}

process.exit(exitCode)
