#!/usr/bin/env node
/**
 * 发布资产名一致性校验（发版链的门禁）。
 *
 * 要保证的不变式：**上传后的真实资产名**与 **latest.yml 里的 path / files[].url** 逐字相同。
 * 破坏它的典型场景：产物名里带空格 → GitHub 上传时把空格换成点（平台侧 sanitize_file_name），
 * 而 latest.yml 写的还是带空格的名字 → electron-updater 拿 latest.yml 拼下载地址 → 404。
 * 0.2.0 就是这么翻车的（发布后人工重传了 latest.yml 才恢复）。
 *
 * 两种模式：
 *   本地（默认）  上传前：比对产物目录、latest.yml、.sha256、SHA256SUMS 之间的名字
 *   线上（--online）上传后：读 gh 上该 tag 的真实资产名，逐字比对
 *
 * 用法：
 *   node scripts/verify-release-assets.mjs [--release-dir <目录>] [--version <版本>] [--tag <tag>]
 *   node scripts/verify-release-assets.mjs --online --tag v0.2.0
 *   node scripts/verify-release-assets.mjs --list          # 打印要上传的文件清单
 *   node scripts/verify-release-assets.mjs --artifact-name "<安装包名>"  # 覆盖推导出的安装包名
 *   node scripts/verify-release-assets.mjs --json          # 机器可读输出
 *
 * 环境变量：
 *   AWP_RELEASE_DIR=<目录>       产物目录，默认 release/
 *   AWP_RELEASE_VERSION=<版本>   期望版本，默认取根 package.json
 *   GH_TOKEN / GITHUB_TOKEN      线上模式读 Release 需要
 *
 * 退出码：
 *   0 通过
 *   1 用法错误
 *   2 必要文件缺失
 *   3 资产名不一致（阻断发布）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArtifactName } from './lib/artifact-name.mjs'
import {
  CHECKSUMS_NAME,
  LATEST_YML_NAME,
  checkLocalAssetConsistency,
  checkRemoteAssetConsistency,
  parseLatestYml,
  publishedAssetNames
} from './lib/release-assets.mjs'
import { resolveGithubAssetName } from './lib/github-asset-name.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const EXIT = {
  OK: 0,
  USAGE: 1,
  MISSING: 2,
  MISMATCH: 3
}

function parseArgs(argv) {
  const args = {
    releaseDir: null,
    version: null,
    tag: null,
    online: false,
    list: false,
    json: false,
    assetsFile: null,
    artifactName: null
  }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    switch (key) {
      case '--release-dir':
      case '--version':
      case '--tag':
      case '--assets-file':
      case '--artifact-name': {
        if (!value || value.startsWith('--')) {
          console.error(`参数 ${key} 缺少取值`)
          process.exit(EXIT.USAGE)
        }
        // 参数名显式映射：去掉所有 '-' 的写法会把 assets-file 变成 assetsfile，容易和调用处对不上
        const argKey = {
          '--release-dir': 'releaseDir',
          '--version': 'version',
          '--tag': 'tag',
          '--assets-file': 'assetsFile',
          '--artifact-name': 'artifactName'
        }[key]
        args[argKey] = value
        i += 1
        break
      }
      case '--online':
        args.online = true
        break
      case '--list':
        args.list = true
        break
      case '--json':
        args.json = true
        break
      case '--help':
      case '-h':
        console.log(
          '用法：node scripts/verify-release-assets.mjs [--release-dir <目录>] [--version <版本>] [--tag <tag>] [--artifact-name <安装包名>] [--online] [--assets-file <json>] [--list] [--json]'
        )
        process.exit(EXIT.OK)
      default:
        console.error(`未知参数：${key}`)
        process.exit(EXIT.USAGE)
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const releaseDir = resolve(root, args.releaseDir || process.env.AWP_RELEASE_DIR || 'release')
const version = args.version || process.env.AWP_RELEASE_VERSION || pkg.version
const tag = args.tag || process.env.AWP_RELEASE_TAG || process.env.GITHUB_REF_NAME || ''

// 安装包名默认按 electron-builder 的 artifactName 推导；
// --artifact-name 用来覆盖它（回归测试「产物名带空格」这类场景）。
const installerName = args.artifactName ?? (await readArtifactName(root, version))
const assetNames = publishedAssetNames(installerName)

/** 每个资产上传后会被平台存成的名字 */
const assetPlan = assetNames.map((localName) => {
  const resolved = resolveGithubAssetName(localName)
  return {
    localName,
    assetName: resolved.name,
    transliterated: resolved.transliterated,
    path: join(relative(root, releaseDir) || 'release', localName)
  }
})

/* -------------------------------- 列表输出 -------------------------------- */

if (args.list) {
  for (const item of assetPlan) console.log(item.path)
  process.exit(EXIT.OK)
}

if (args.json) {
  console.log(
    JSON.stringify(
      {
        version,
        installerName,
        releaseDir,
        assets: assetPlan,
        expectedAssetNames: assetPlan.map((item) => item.assetName)
      },
      null,
      2
    )
  )
  process.exit(EXIT.OK)
}

/* ------------------------------ 本地一致性检查 ------------------------------ */

function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

function listExistingFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => {
    try {
      return statSync(join(dir, name)).isFile()
    } catch {
      return false
    }
  })
}

function printReport(title, checks, problems) {
  const width = Math.max(...checks.map((check) => check.name.length))
  console.log(`\n${title}\n`)
  for (const check of checks) {
    console.log(`  ${check.status.padEnd(5)}  ${check.name.padEnd(width)}  ${check.detail}`)
  }
  console.log(`\n通过 ${checks.length - problems.length} 项，失败 ${problems.length} 项`)
  if (problems.length > 0) {
    console.error('\n未通过的项目：')
    for (const problem of problems) console.error(`  - ${problem.name}：${problem.detail}`)
  }
}

if (!args.online) {
  if (!existsSync(releaseDir)) {
    console.error(`找不到产物目录：${releaseDir}`)
    console.error('请先执行 pnpm dist 产出安装包。')
    process.exit(EXIT.MISSING)
  }

  const existing = listExistingFiles(releaseDir)
  const local = checkLocalAssetConsistency({
    installerName,
    existingFiles: existing,
    latestYmlText: readIfExists(join(releaseDir, LATEST_YML_NAME)),
    sha256Text: readIfExists(join(releaseDir, `${installerName}.sha256`)),
    sha256SumsText: readIfExists(join(releaseDir, CHECKSUMS_NAME))
  })

  console.log(`\n发布资产名一致性校验（上传前）· ${installerName}`)
  console.log(`  产物目录  ${releaseDir}`)
  console.log(`  待发布资产（本地名 → 上传后的资产名）`)
  for (const item of assetPlan) {
    const arrow = item.assetName === item.localName ? '→' : '→'
    console.log(`    ${item.localName}  ${arrow}  ${item.assetName ?? '（推不出来）'}`)
  }

  printReport('检查项', local.checks, local.problems)
  if (local.problems.length > 0) {
    console.error(
      '\n资产名不一致：发布会被拦住。修法见 scripts/lib/github-asset-name.mjs 顶部的依据说明。'
    )
    process.exit(EXIT.MISMATCH)
  }
  console.log('\n结论：上传后的资产名与 latest.yml 里的 path / files[].url 逐字一致。')
  process.exit(EXIT.OK)
}

/* ------------------------------- 线上一致性检查 ------------------------------- */

/**
 * 取线上真实资产名。
 *
 * 优先用 gh release view（gh 对草稿也会并行按 tag 与草稿两种方式查找，所以草稿态也能查）；
 * 查不到时回退到 REST 的 release 列表（含草稿）按 tag 找。
 */
function fetchRemoteAssetNames(targetTag) {
  const errors = []
  try {
    const out = execFileSync('gh', ['release', 'view', targetTag, '--json', 'assets'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const data = JSON.parse(out)
    const names = (data.assets ?? []).map((asset) => asset.name)
    return { source: 'gh release view', names }
  } catch (error) {
    errors.push(`gh release view：${error?.stderr?.toString().trim() || error?.message}`)
  }

  const repo = process.env.GITHUB_REPOSITORY
  if (!repo) {
    console.error(errors.join('\n'))
    console.error('没有 GITHUB_REPOSITORY 环境变量，无法回退到 REST 查询。')
    process.exit(EXIT.MISSING)
  }
  try {
    const out = execFileSync('gh', ['api', `repos/${repo}/releases`, '--paginate'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const releases = JSON.parse(out)
    const release = releases.find((item) => item.tag_name === targetTag)
    if (!release) {
      console.error(`线上找不到 tag ${targetTag} 对应的 Release`)
      process.exit(EXIT.MISSING)
    }
    return {
      source: `gh api repos/${repo}/releases`,
      names: (release.assets ?? []).map((asset) => asset.name)
    }
  } catch (error) {
    console.error(errors.join('\n'))
    console.error(`gh api 查询失败：${error?.stderr?.toString().trim() || error?.message}`)
    process.exit(EXIT.MISSING)
  }
}

function readRemoteAssetNamesFromFile(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (Array.isArray(data)) return data.map((item) => (typeof item === 'string' ? item : item.name))
  return (data.assets ?? []).map((asset) => asset.name)
}

const remote = args.assetsFile
  ? { source: `文件 ${args.assetsFile}`, names: readRemoteAssetNamesFromFile(args.assetsFile) }
  : fetchRemoteAssetNames(tag)

const expectedAssetNames = assetPlan.map((item) => item.assetName)
const remoteCheck = checkRemoteAssetConsistency({
  expectedAssetNames,
  remoteAssetNames: remote.names
})

// latest.yml 里的名字也必须与线上真实资产名逐字相同
const latestYmlText = readIfExists(join(releaseDir, LATEST_YML_NAME))
if (latestYmlText) {
  const yml = parseLatestYml(latestYmlText)
  const installerAssetName = expectedAssetNames[0]
  remoteCheck.checks.push({
    name: 'latest.yml path 与线上资产名一致',
    status: yml.path === installerAssetName ? 'PASS' : 'FAIL',
    detail: `latest.yml path = ${yml.path ?? '（缺失）'}，期望 ${installerAssetName}`
  })
  const badUrl = yml.urls.find((url) => url !== installerAssetName)
  remoteCheck.checks.push({
    name: 'latest.yml files[].url 与线上资产名一致',
    status: yml.urls.length > 0 && badUrl === undefined ? 'PASS' : 'FAIL',
    detail:
      yml.urls.length === 0
        ? 'latest.yml 里没有 files[].url'
        : badUrl !== undefined
          ? `files[].url 里有 ${badUrl}，期望 ${installerAssetName}`
          : `${yml.urls.length} 项，全部等于 ${installerAssetName}`
  })
  remoteCheck.problems = remoteCheck.checks.filter((check) => check.status === 'FAIL')
}

console.log(`\n线上资产名核对 · ${tag}`)
console.log(`  来源  ${remote.source}`)
console.log(`  期望资产名（来自产物目录与 latest.yml）`)
for (const name of expectedAssetNames) console.log(`    - ${name}`)
console.log('  线上真实资产名')
for (const name of remote.names) console.log(`    - ${name}`)

printReport('检查项', remoteCheck.checks, remoteCheck.problems)
if (remoteCheck.problems.length > 0) {
  console.error('\n线上资产名与 latest.yml 不一致：不要发布这个 Release。')
  console.error('修法：把产物名改成平台不会改写的名字（改 electron-builder 的 artifactName），重新打包。')
  process.exit(EXIT.MISMATCH)
}
console.log('\n结论：线上真实资产名与 latest.yml 里的 path / files[].url 逐字一致。')
process.exit(EXIT.OK)
