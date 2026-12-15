#!/usr/bin/env node
/**
 * 打包配置校验（轻量版）。
 *
 * 为什么要有这一步：打包配置刚从 electron-builder.yml 迁到 electron-builder.config.mjs，
 * 而 CI 里原本**完全没有校验打包配置**——配置写错只有打 tag 跑 release.yml 才会炸，
 * 那时候修一次要重新发一版。
 *
 * 这一步刻意**不做完整 NSIS 打包**：
 *   · 完整打包要下载 Electron 运行时、跑 electron-builder、在 runner 上花几分钟；
 *   · CI 每次提交都跑一遍，时间成本不划算。
 * 它只做三件快事：
 *   1. 配置能被 Node 正常 import（语法错、依赖缺失、update-feed.json 坏了都会暴露）；
 *   2. 关键字段合法（appId / productName / 输出目录 / files / nsis target）；
 *   3. 能算出「这次发布会产出哪些文件」，并和 verify:release 的期望对齐。
 *
 * 用法：
 *   pnpm verify:packaging
 *   pnpm verify:packaging -- --json    以 JSON 输出（便于机器消费）
 *
 * 退出码：0 全部通过（可能有警告）；1 有必须修的问题。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expandArtifactName, readArtifactName } from './lib/artifact-name.mjs'
import { isGithubSafeAssetName, resolveGithubAssetName } from './lib/github-asset-name.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const desktop = join(root, 'apps', 'desktop')
const asJson = process.argv.includes('--json')

const problems = []
const warnings = []
const checks = []

function pass(name, detail) {
  checks.push({ name, status: 'PASS', detail })
}
function warn(name, detail) {
  checks.push({ name, status: 'WARN', detail })
  warnings.push(name + '：' + detail)
}
function fail(name, detail) {
  checks.push({ name, status: 'FAIL', detail })
  problems.push(name + '：' + detail)
}

/* ---------------------------- 1. 配置能否解析 ---------------------------- */

let config = null
try {
  const module = await import(
    pathToFileURL(join(desktop, 'electron-builder.config.mjs')).href + '?t=' + Date.now()
  )
  config = module.default
  if (!config || typeof config !== 'object') {
    fail('配置模块', '默认导出不是对象')
  } else {
    pass('配置模块', 'electron-builder.config.mjs 可解析')
  }
} catch (error) {
  fail('配置模块', '解析失败：' + (error?.message ?? String(error)))
}

/* ------------------------------ 2. 关键字段 ------------------------------ */

const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const desktopPkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))

if (config) {
  if (typeof config.appId === 'string' && config.appId.trim()) {
    pass('appId', config.appId)
  } else {
    fail('appId', '缺失或不是非空字符串')
  }

  const productName = typeof config.productName === 'string' ? config.productName.trim() : ''
  if (productName) {
    pass('productName', productName)
  } else {
    fail('productName', '缺失或不是非空字符串')
  }

  const output = config.directories?.output
  if (typeof output === 'string' && output.trim()) {
    pass('输出目录', output)
  } else {
    fail('输出目录', 'directories.output 缺失')
  }

  if (Array.isArray(config.files) && config.files.length > 0) {
    pass('files', config.files.join(', '))
  } else {
    fail('files', 'files 为空——打包进去的应用没有任何内容')
  }

  const targets = config.win?.target
  const targetNames = Array.isArray(targets)
    ? targets.map((item) => (typeof item === 'string' ? item : item?.target)).filter(Boolean)
    : []
  if (targetNames.includes('nsis')) {
    pass('Windows 打包目标', targetNames.join(', '))
  } else {
    fail('Windows 打包目标', 'win.target 里没有 nsis——发不出安装包')
  }

  if (config.nsis && typeof config.nsis === 'object') {
    pass('NSIS 选项', Object.keys(config.nsis).join(', ') || '(空对象，用默认值)')
  } else {
    fail('NSIS 选项', 'nsis 段缺失')
  }

  const resources = Array.isArray(config.extraResources) ? config.extraResources : []
  if (resources.length === 0) {
    warn('extraResources', '没有配置额外资源')
  }
  for (const item of resources) {
    const from = typeof item?.from === 'string' ? item.from : ''
    const target = join(desktop, from)
    if (!from) {
      fail('extraResources', '有条目缺 from')
    } else if (existsSync(target)) {
      pass('extraResources ' + from, '存在（' + statSync(target).size + ' 字节）')
    } else {
      warn(
        'extraResources ' + from,
        '文件不存在——本 job 没编 Rust bridge 时属于正常；release 流水线里它必须存在'
      )
    }
  }

  /* --------------------------- 3. 产物清单 --------------------------- */

  const publish = Array.isArray(config.publish) ? config.publish[0] : null
  /**
   * 产物名以 electron-builder 的 artifactName 为准。
   *
   * 这里必须和 scripts/lib/artifact-name.mjs 算出的一致：发版链上「产物名 →
   * latest.yml → 线上资产名」是一条线，解析出两套名字就等于这条线断了。
   */
  const artifactName = await readArtifactName(root, rootPkg.version)
  const configArtifactName =
    typeof config.artifactName === 'string' && config.artifactName.trim()
      ? expandArtifactName(config.artifactName.trim(), {
          productName: productName || 'AgentWorkPlatform',
          version: rootPkg.version,
          ext: 'exe'
        })
      : artifactName

  if (artifactName !== configArtifactName) {
    fail(
      '产物名解析',
      `命名推导得到 ${artifactName}，配置 artifactName 展开得到 ${configArtifactName}，两者不一致`
    )
  } else {
    pass('产物名解析', artifactName)
  }

  /**
   * 产物名不能含平台会改写的字符（空格等）。
   *
   * GitHub 上传 Release 资产时会规范化文件名（空格 → 点），
   * 名字被改写后线上资产名就与 latest.yml 里的 path / files[].url 对不上，
   * electron-updater 拼出的下载地址会 404。0.2.0 发布后人工补救过一次。
   * 依据见 scripts/lib/github-asset-name.mjs。
   */
  if (isGithubSafeAssetName(artifactName)) {
    pass('产物名 GitHub 安全', artifactName + '（上传后原样保留）')
  } else {
    const resolved = resolveGithubAssetName(artifactName)
    fail(
      '产物名 GitHub 安全',
      `上传后资产名会变成 ${resolved.name ?? '（推不出来）'}，与 latest.yml 里的名字不一致；` +
        '请改 electron-builder.config.mjs 的 artifactName'
    )
  }

  const artifacts = []
  if (artifactName) {
    artifacts.push(artifactName)
    artifacts.push(artifactName + '.blockmap')
    artifacts.push(artifactName + '.sha256')
  }
  artifacts.push('SHA256SUMS')
  if (publish?.url) {
    artifacts.push('latest.yml')
    if (String(publish.url).startsWith('https://')) {
      pass('自动更新源', publish.provider + ' / ' + publish.url)
    } else {
      fail('自动更新源', 'url 不是 https:// 开头：' + publish.url)
    }
  } else {
    warn('自动更新源', 'update-feed.json 的 url 为空——本次产物不含 latest.yml')
  }
  pass('预期产物', artifacts.join('、'))

  /* --------------------------- 4. 构建输入 --------------------------- */

  const outDir = join(desktop, 'out')
  if (existsSync(outDir)) {
    pass('构建产物目录', 'out/ 存在')
  } else {
    warn('构建产物目录', 'out/ 不存在——先跑 pnpm build，否则 files 里的 out/**/* 会是空的')
  }

  const icon = join(desktop, 'build', 'icon.ico')
  if (existsSync(icon)) {
    pass('应用图标', 'build/icon.ico 存在')
  } else {
    fail('应用图标', 'build/icon.ico 缺失——verify:release 会判产物不合格')
  }

  if (rootPkg.version !== desktopPkg.version) {
    fail(
      '版本一致',
      '根 package.json ' + rootPkg.version + ' 与 apps/desktop/package.json ' + desktopPkg.version + ' 不一致'
    )
  } else {
    pass('版本一致', rootPkg.version)
  }
}

/* -------------------------------- 汇总 -------------------------------- */

if (!asJson) {
  console.log('\n打包配置校验 · electron-builder.config.mjs\n')
  const width = Math.max(...checks.map((item) => item.name.length))
  for (const item of checks) {
    console.log('  ' + item.status.padEnd(5) + '  ' + item.name.padEnd(width) + '  ' + item.detail)
  }
  console.log('\n通过 ' + checks.filter((i) => i.status === 'PASS').length + ' 项，警告 ' + warnings.length + ' 项，失败 ' + problems.length + ' 项')
  if (warnings.length > 0) {
    console.log('\n警告（不阻断）：')
    for (const item of warnings) console.log('  - ' + item)
  }
  if (problems.length > 0) {
    console.error('\n必须修的问题：')
    for (const item of problems) console.error('  - ' + item)
  }
} else {
  console.log(JSON.stringify({ checks, problems, warnings }, null, 2))
}

process.exit(problems.length > 0 ? 1 : 0)
