#!/usr/bin/env node
/**
 * 为发布产物生成 SHA-256 校验文件。
 *
 * 零第三方依赖，只读产物、只写校验文件。
 *
 * 产出：
 *   <安装包名>.sha256   单文件校验（sha256sum 格式：<hex>  <文件名>），下载后可直接核对
 *   SHA256SUMS          全部发布资产的合并校验表（sha256sum -c 可直接校验）
 *
 * 用法：
 *   pnpm release:checksum
 *   node scripts/write-checksums.mjs --release-dir release --version 0.2.0
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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

function readProductName() {
  const builderConfig = join(root, 'apps', 'desktop', 'electron-builder.yml')
  if (existsSync(builderConfig)) {
    const matched = readFileSync(builderConfig, 'utf8').match(/^productName:\s*(.+)$/m)
    if (matched) return matched[1].trim().replace(/^['"]|['"]$/g, '')
  }
  return 'AgentWorkPlatform'
}

const product = readProductName()
const installerName = `${product} Setup ${version}.exe`
const installer = join(releaseDir, installerName)

if (!existsSync(installer)) {
  console.error(`找不到安装包：${installer}`)
  console.error('请先执行 pnpm dist 产出 NSIS 安装包。')
  process.exit(1)
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const installerSha256 = sha256(installer)
writeFileSync(join(releaseDir, `${installerName}.sha256`), `${installerSha256}  ${installerName}\n`, 'utf8')

// 合并校验表：安装包 + 随包发布的其它资产（blockmap / latest.yml）
const assets = [installerName]
for (const name of readdirSync(releaseDir)) {
  if (name === installerName || name === 'SHA256SUMS' || name.endsWith('.sha256')) continue
  if (!statSync(join(releaseDir, name)).isFile()) continue
  if (!name.endsWith('.yml') && !name.endsWith('.blockmap')) continue
  assets.push(name)
}
assets.sort()

const lines = assets.map((name) => `${sha256(join(releaseDir, name))}  ${name}`)
writeFileSync(join(releaseDir, 'SHA256SUMS'), `${lines.join('\n')}\n`, 'utf8')

console.log(`\n已生成校验文件（${releaseDir}）`)
console.log(`  ${installerName}.sha256  ${installerSha256}`)
console.log(`  SHA256SUMS               ${assets.length} 个资产`)
for (const name of assets) console.log(`    - ${name}`)
console.log('\n核对方式：')
console.log(`  Windows：Get-FileHash '.\\${installerName}' -Algorithm SHA256`)
console.log('  Linux/macOS：sha256sum -c SHA256SUMS')
