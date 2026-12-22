import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  buildAumid,
  isExecutableFileStats,
  isMsixPackageTarget,
  isProcessStartedBefore,
  packageFamilyNameOf,
  packageVersionOf,
  planGuiLaunch,
  resolveMsixExecutable,
  selectMsixApplication,
  type MsixPackageInfo,
  type MsixTarget
} from '../packages/core/src/msix'
import { agentManifestSchema } from '../packages/core/src/types'
import { isUsableExecutable } from '../apps/desktop/src/main/agents/executable-file'
import {
  isMsixAppExecutionAlias,
  resolveAliasExe
} from '../apps/desktop/src/main/agents/msix-fs'

/**
 * Store / MSIX 包形态的回归。
 *
 * 背景（本机实测）：ChatGPT 桌面端是 Microsoft Store 包 OpenAI.Codex，
 * %LOCALAPPDATA%\Microsoft\WindowsApps\chatgpt-desktop.exe 只是 0 字节的
 * 应用执行别名（reparse point）。把它当普通可执行文件时：
 *   · stat 跟随 reparse 会 EACCES，按文件探测根本找不到；
 *   · 即使硬塞给 bridge，已有实例时只拿得到秒退的转发壳 pid，窗口也匹配不上。
 * 所以这里钉死四件事：别名不当 exe、真实 exe 解析得出来、进程名指向真实进程、
 * 启动与接管按真实 exe 分支决策。
 */

const AGENTS_DIR = fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))

function readManifest(id: string): any {
  return JSON.parse(readFileSync(join(AGENTS_DIR, id + '.json'), 'utf8'))
}

function allManifests(): any[] {
  return readdirSync(AGENTS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(AGENTS_DIR, name), 'utf8')))
}

const ALIAS_NAME = 'chatgpt-desktop.exe'

const PACKAGE_INFO: MsixPackageInfo = {
  name: 'OpenAI.Codex',
  packageFullName: 'OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0',
  packageFamilyName: 'OpenAI.Codex_2p2nqsd0c76g0',
  version: '26.1215.8310.0',
  installLocation:
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0',
  applications: [
    {
      id: 'App',
      executable: 'app\\ChatGPT.exe',
      entryPoint: 'Windows.FullTrustApplication'
    },
    {
      id: 'CodexChromeNativeHost',
      executable: 'app\\resources\\plugins\\extension-host.exe',
      entryPoint: 'Windows.FullTrustApplication'
    }
  ]
}

const PACKAGE_TARGET: MsixTarget = {
  packageName: 'OpenAI.Codex',
  packageFamilyName: 'OpenAI.Codex_2p2nqsd0c76g0',
  version: '26.1215.8310.0',
  exePath:
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe',
  aumid: 'OpenAI.Codex_2p2nqsd0c76g0!App',
  installLocation:
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0',
  source: 'appx'
}

test('chatgpt-gui 不再把 0 字节应用执行别名当成可执行文件', () => {
  const manifest = readManifest('chatgpt-gui')
  assert.ok(
    !manifest.executables.includes(ALIAS_NAME),
    'executables 不得包含应用执行别名：' + JSON.stringify(manifest.executables)
  )
  assert.ok(
    manifest.executables.includes('ChatGPT.exe'),
    'executables 要指向包内真实 exe 名'
  )
  assert.equal(
    manifest.installHints.appPaths.length,
    0,
    'appPaths 不得再指向别名路径'
  )
  assert.ok(
    !manifest.installHints.appPaths.some((path: string) => path.includes('WindowsApps')),
    'appPaths 不得指向 WindowsApps 别名目录'
  )
  assert.ok(
    manifest.installHints.registryNames.includes('ChatGPT'),
    'registryNames 用 Appx 显示名'
  )
  assert.deepEqual(
    manifest.msix.packageNames,
    ['OpenAI.Codex'],
    '包名要写进 msix 提示'
  )
  assert.equal(manifest.msix.appId, 'App', '包内 Application Id 要写明')
  assert.deepEqual(
    manifest.msix.packageFamilyNames,
    ['OpenAI.Codex_2p2nqsd0c76g0'],
    '包家族名要写明（别名目录与 AUMID 都靠它）'
  )
  const parsed = agentManifestSchema.safeParse(manifest)
  assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.message)
})

test('别名与 0 字节文件都不是可执行文件', () => {
  assert.equal(isExecutableFileStats({ size: 0, isFile: true }), false, '0 字节文件不是 exe')
  assert.equal(
    isExecutableFileStats({ size: 100, isFile: true, isSymbolicLink: true }),
    false,
    'reparse point 不是普通 exe'
  )
  assert.equal(isExecutableFileStats({ size: 100, isFile: false }), false, '目录不是 exe')
  assert.equal(isExecutableFileStats({ size: 100, isFile: true }), true, '真实 exe 才是 exe')
  assert.equal(
    isMsixPackageTarget(
      'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe'
    ),
    true,
    '包目录里的目标是包路径'
  )
  assert.equal(
    isMsixPackageTarget('D:\\install\\Qoder_CN\\Qoder CN\\Qoder CN.exe'),
    false,
    '普通安装目录不是包路径'
  )
})

test('本机若存在 Store 应用别名，必须被判成别名而不是 exe', (t) => {
  const alias = join(
    process.env.LOCALAPPDATA ?? '',
    'Microsoft',
    'WindowsApps',
    'OpenAI.Codex_2p2nqsd0c76g0',
    ALIAS_NAME
  )
  // 别名是 reparse point：existsSync 跟随链接会 EACCES 返回 false，只能用 lstat 判存在
  const aliasExists = (() => {
    try {
      lstatSync(alias)
      return true
    } catch {
      return false
    }
  })()
  if (!aliasExists) {
    t.skip('本机没有安装 OpenAI.Codex 包，跳过别名实测')
    return
  }
  assert.equal(
    existsSync(alias),
    false,
    '别名的 stat 会 EACCES：existsSync 必须是 false（这正是当年探测不到它的原因）'
  )
  assert.equal(isMsixAppExecutionAlias(alias), true, '别名必须被识别')
  assert.equal(isUsableExecutable(alias), false, '别名不得被当作可执行文件')
  const real = resolveAliasExe('OpenAI.Codex_2p2nqsd0c76g0', ['ChatGPT.exe'])
  assert.ok(real, '必须能从别名反查真实 exe')
  assert.ok(real.endsWith('\\app\\ChatGPT.exe'), '真实 exe 在包目录里：' + real)
  assert.equal(isUsableExecutable(real), true, '真实 exe 可以当可执行文件')
})

test('从包信息解析出受保护包目录里的真实 exe 与包激活用 AUMID', () => {
  const resolved = resolveMsixExecutable(PACKAGE_INFO, 'App')
  assert.ok(resolved)
  assert.equal(
    resolved!.exePath,
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe'
  )
  assert.equal(resolved!.appId, 'App')
  assert.equal(selectMsixApplication(PACKAGE_INFO)?.id, 'App', '默认取第一个全信任应用')
  assert.equal(
    selectMsixApplication(PACKAGE_INFO, 'CodexChromeNativeHost')?.id,
    'CodexChromeNativeHost'
  )
  assert.equal(
    packageFamilyNameOf(PACKAGE_INFO.packageFullName),
    'OpenAI.Codex_2p2nqsd0c76g0'
  )
  assert.equal(packageVersionOf(PACKAGE_INFO.packageFullName), '26.1215.8310.0')
  assert.equal(
    buildAumid('OpenAI.Codex_2p2nqsd0c76g0', 'App'),
    'OpenAI.Codex_2p2nqsd0c76g0!App'
  )
})

test('窗口匹配用的进程名是真实进程名，不是别名', () => {
  const manifest = readManifest('chatgpt-gui')
  assert.ok(manifest.window.processNames.includes('ChatGPT'), '真实进程名要在列表里')
  assert.ok(
    !manifest.window.processNames.includes('chatgpt-desktop'),
    '别名不是进程名，不能进 processNames'
  )
  assert.ok(manifest.window.titlePatterns.includes('ChatGPT'), '窗口标题按真实标题匹配')
})

test('启动与接管的分支决策：真实 exe 优先，包激活兜底，匹配一律用真实 exe', () => {
  // 普通条目：直接启动 resolvedPath，没有兜底
  const plain = planGuiLaunch({
    resolvedPath: 'D:\\install\\Qoder_CN\\Qoder CN\\Qoder CN.exe',
    spawnArgs: ['--disable-direct-composition']
  })
  assert.ok(plain)
  assert.equal(plain!.primary.exe, 'D:\\install\\Qoder_CN\\Qoder CN\\Qoder CN.exe')
  assert.deepEqual(plain!.primary.args, ['--disable-direct-composition'])
  assert.equal(plain!.fallback, null)
  assert.equal(plain!.packageLaunch, false)
  assert.equal(plain!.matchExe, 'D:\\install\\Qoder_CN\\Qoder CN\\Qoder CN.exe')

  // 包形态：首选包目录里的真实 exe；失败时回退 shell:AppsFolder 包激活
  const pkg = planGuiLaunch({ resolvedPath: null, msix: PACKAGE_TARGET })
  assert.ok(pkg)
  assert.equal(pkg!.primary.exe, PACKAGE_TARGET.exePath)
  assert.equal(pkg!.fallback?.exe, 'explorer.exe')
  assert.deepEqual(
    pkg!.fallback?.args,
    ['shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App']
  )
  assert.equal(pkg!.matchExe, PACKAGE_TARGET.exePath, '接管与重绑定都按真实 exe 匹配')
  assert.equal(pkg!.packageLaunch, true)

  // 既没有路径也没有包目标 → 没有启动计划（诚实：不可直启）
  assert.equal(planGuiLaunch({ resolvedPath: null }), null)
})

test('转发接管：窗口进程早于本次启动 → 不是我们拥有的进程', () => {
  const launchedAt = 1_800_000_000_000
  assert.equal(
    isProcessStartedBefore(launchedAt - 5_000, launchedAt),
    true,
    '用户自己开的实例：停止会话不能杀它'
  )
  assert.equal(
    isProcessStartedBefore(launchedAt + 5_000, launchedAt),
    false,
    '我们拉起来的进程：停止会话要收掉它'
  )
  assert.equal(
    isProcessStartedBefore(null, launchedAt),
    false,
    '拿不到创建时间时按未知处理，保持旧行为'
  )
  assert.equal(isProcessStartedBefore(undefined, launchedAt), false)
})

test('包形态只加在 ChatGPT GUI 上，其它条目一律不动', () => {
  const withMsix = allManifests()
    .filter((manifest) => manifest.msix)
    .map((manifest) => manifest.id)
  assert.deepEqual(withMsix, ['chatgpt-gui'])
  for (const id of [
    'antigravity-cli',
    'antigravity-gui',
    'minimax-code-gui',
    'codex',
    'qoder',
    'zcode',
    'workbuddy'
  ]) {
    const manifest = readManifest(id)
    assert.equal(manifest.msix, undefined, id + ' 不该声明包形态')
    assert.ok(!manifest.executables.includes(ALIAS_NAME), id + ' 不该出现别名')
  }
})
