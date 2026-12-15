#!/usr/bin/env node
/**
 * 为发布产物生成 SHA-256 校验文件。
 *
 * 零第三方依赖，只读产物、只写校验文件。
 *
 * 产出：
 *   <安装包名>.sha256   单文件校验（sha256sum 格式：<hex>  <文件名>），下载后可直接核对
 *   SHA256SUMS          本次会发布的资产的合并校验表（sha256sum -c 可直接校验）
 *
 * 两处容易出错的地方，这里按「上传后的真实资产名」统一处理：
 *   1. 单文件校验里写的是**安装包的资产名**（不是 .sha256 自己的名字）；
 *   2. 合并校验表只列**真正会发布的资产**，不把打包目录里的其它文件（如 builder-debug.yml）算进去。
 *
 * 用法：
 *   pnpm release:checksum
 *   node scripts/write-checksums.mjs --release-dir release --version 0.2.0
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArtifactName } from './lib/artifact-name.mjs'
import { resolveGithubAssetName } from './lib/github-asset-name.mjs'
import { checksummedAssetNames } from './lib/release-assets.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function parseArgs(argv) {
  const args = { releaseDir: null, version: null }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--release-dir' || key === '--version') {
      if (!value || value.startsWith('--')) {
        console.error(`参数 ${key} 缺少取值`)
        process.exit(1)
      }
      args[key.replace('--', '').replace('-', '')] = value
      i += 1
    } else if (key === '--help' || key === '-h') {
      console.log('用法：node scripts/write-checksums.mjs [--release-dir <目录>] [--version <版本>]')
      process.exit(0)
    } else {
      console.error(`未知参数：${key}`)
      process.exit(1)
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const releaseDir = resolve(root, args.releasedir || process.env.AWP_RELEASE_DIR || 'release')
const version = args.version || process.env.AWP_RELEASE_VERSION || pkg.version

const installerName = await readArtifactName(root, version)
const installer = join(releaseDir, installerName)

if (!existsSync(installer)) {
  console.error(`找不到安装包：${installer}`)
  console.error('请先执行 pnpm dist 产出 NSIS 安装包。')
  process.exit(1)
}

/**
 * 上传后的真实资产名。
 *
 * GitHub 会把文件名里平台不接受的字符改掉（空格 → 点），
 * 产物名一旦和规范化结果对不上，线上资产名就与 latest.yml / 校验文件里的名字不一致，
 * 自动更新会 404。这里直接报错，不要生成「本地看着对、线上是另一个名」的校验文件。
 */
function assetNameOf(localName) {
  const resolved = resolveGithubAssetName(localName)
  if (resolved.transliterated || resolved.name === null) {
    console.error(`产物名 ${localName} 无法推算上传后的资产名：${resolved.notes.join('；')}`)
    process.exit(1)
  }
  if (resolved.name !== localName) {
    console.error(`产物名 ${localName} 上传后会被 GitHub 改名为 ${resolved.name}`)
    console.error('请改 apps/desktop/electron-builder.config.mjs 的 artifactName，用不含空格等字符的名字。')
    process.exit(1)
  }
  return resolved.name
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const installerAssetName = assetNameOf(installerName)
const installerSha256 = sha256(installer)
writeFileSync(
  join(releaseDir, `${installerName}.sha256`),
  `${installerSha256}  ${installerAssetName}\n`,
  'utf8'
)

// 合并校验表：只列本次会发布的资产（不含 SHA256SUMS 自己）。
// 文件缺失时跳过并提示——发布前的资产名校验会拦住缺失的资产。
const assets = []
const missing = []
for (const localName of checksummedAssetNames(installerName)) {
  const file = join(releaseDir, localName)
  if (!existsSync(file) || !statSync(file).isFile()) {
    missing.push(localName)
    continue
  }
  assets.push({ localName, assetName: assetNameOf(localName) })
}

const lines = assets.map((item) => `${sha256(join(releaseDir, item.localName))}  ${item.assetName}`)
writeFileSync(join(releaseDir, 'SHA256SUMS'), `${lines.join('\n')}\n`, 'utf8')

console.log(`\n已生成校验文件（${releaseDir}）`)
console.log(`  ${installerName}.sha256  ${installerSha256}`)
console.log(`  SHA256SUMS               ${assets.length} 个资产`)
for (const item of assets) console.log(`    - ${item.assetName}`)
if (missing.length > 0) {
  console.log(`\n⚠️ 以下会发布的资产在产物目录里不存在，未写进 SHA256SUMS：`)
  for (const name of missing) console.log(`  - ${name}`)
  console.log('发布前的资产名校验（pnpm verify:assets）会拦住这类缺失。')
}
console.log('\n核对方式：')
console.log(`  Windows：Get-FileHash '.\\${installerName}' -Algorithm SHA256`)
console.log('  Linux/macOS：sha256sum -c SHA256SUMS')
