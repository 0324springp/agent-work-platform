import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildAumid,
  packageFamilyNameOf,
  packageVersionOf,
  resolveMsixExecutable,
  type AgentMsixHints,
  type MsixPackageInfo,
  type MsixTarget
} from '@awp/core'
import { AGENT_MANIFESTS } from '@awp/registry'
import { getDataDir } from '../env'
import { createLogger } from '../logger'
import { resolveAliasExe } from './msix-fs'

const log = createLogger('agents-msix')

/** 包安装目录里的可执行文件：受保护目录，形如 C:\Program Files\WindowsApps\<包全名>\app\Xxx.exe */
const PACKAGE_PATH = /\\WindowsApps\\([^\\]+)\\(.+)$/i

const CACHE_FILE = 'msix-index.json'
/** 没装包时的负缓存时长：避免每次探测都去跑一次 PowerShell */
const MISS_TTL_MS = 30 * 60 * 1000

interface MsixCache {
  scannedAt: number
  targets: MsixTarget[]
  /** 已知没装的包家族名 */
  misses: string[]
}

let memory: MsixCache | null = null
let loading: Promise<void> | null = null

function cachePath(): string {
  return join(getDataDir(), CACHE_FILE)
}

function loadCache(): MsixCache | null {
  if (memory) return memory
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), 'utf8')) as MsixCache
    if (!Array.isArray(parsed.targets)) return null
    memory = {
      scannedAt: Number(parsed.scannedAt) || 0,
      targets: parsed.targets,
      misses: Array.isArray(parsed.misses) ? parsed.misses : []
    }
    return memory
  } catch {
    return null
  }
}

function saveCache(cache: MsixCache): void {
  memory = cache
  try {
    writeFileSync(cachePath(), JSON.stringify(cache), 'utf8')
  } catch (error) {
    log.debug('写入 MSIX 缓存失败', { error: String(error) })
  }
}

/** 缓存里命中且文件仍在的包目标（包更新后旧路径会消失，届时重新解析） */
function cachedTarget(familyNames: string[]): MsixTarget | null {
  const cache = loadCache()
  if (!cache) return null
  for (const target of cache.targets) {
    if (familyNames.length && !familyNames.includes(target.packageFamilyName)) continue
    if (!existsSync(target.exePath)) continue
    return target
  }
  return null
}

/** 已知没装（负缓存命中） */
function isKnownMissing(familyNames: string[]): boolean {
  const cache = loadCache()
  if (!cache) return false
  if (Date.now() - cache.scannedAt > MISS_TTL_MS) return false
  if (!familyNames.length) return false
  return familyNames.some((name) => cache.misses.includes(name))
}

const PS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$names = @(__NAMES__)',
  '$out = @()',
  'foreach ($n in $names) {',
  '  $pkg = Get-AppxPackage -Name $n | Select-Object -First 1',
  '  if (-not $pkg) { continue }',
  '  $apps = @()',
  '  try {',
  '    $manifest = Get-AppxPackageManifest -Package $pkg',
  '    foreach ($app in $manifest.Package.Applications.Application) {',
  '      $apps += @{ id = [string]$app.Id; executable = [string]$app.Executable; entryPoint = [string]$app.EntryPoint }',
  '    }',
  '  } catch { }',
  '  $out += @{',
  '    name = [string]$pkg.Name',
  '    packageFullName = [string]$pkg.PackageFullName',
  '    packageFamilyName = [string]$pkg.PackageFamilyName',
  '    version = [string]$pkg.Version',
  '    installLocation = [string]$pkg.InstallLocation',
  '    applications = $apps',
  '  }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Depth 5 -Compress'
].join('\n')

/** 查已安装的 Store 包（Get-AppxPackage 是权威来源） */
function queryAppxPackages(packageNames: string[]): MsixPackageInfo[] {
  const names = [...new Set(packageNames.filter(Boolean))]
  if (names.length === 0) return []
  const literal = names.map((name) => "'" + name.replace(/'/g, "''") + "'").join(',')
  const script = PS_SCRIPT.replace('__NAMES__', literal)
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded
      ],
      { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    )
    if (!result.stdout) return []
    const parsed = JSON.parse(result.stdout.trim() || '[]') as unknown
    const list = Array.isArray(parsed) ? parsed : [parsed]
    return list.filter(
      (item): item is MsixPackageInfo =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as MsixPackageInfo).installLocation === 'string'
    )
  } catch (error) {
    log.debug('查询 Store 包失败', { error: String(error) })
    return []
  }
}

/** 从包信息里构造启动目标 */
function targetFromPackageInfo(
  info: MsixPackageInfo,
  appId?: string
): MsixTarget | null {
  const resolved = resolveMsixExecutable(info, appId)
  if (!resolved) return null
  return {
    packageName: info.name,
    packageFamilyName: info.packageFamilyName,
    version: info.version,
    exePath: resolved.exePath,
    aumid: buildAumid(info.packageFamilyName, resolved.appId),
    installLocation: info.installLocation,
    source: 'appx'
  }
}

/** 从应用执行别名的链接目标反查真实 exe（不用 PowerShell，毫秒级） */
function targetFromAlias(
  hints: AgentMsixHints,
  exeNames: string[]
): MsixTarget | null {
  for (const familyName of hints.packageFamilyNames ?? []) {
    const exePath = resolveAliasExe(familyName, exeNames)
    if (!exePath) continue
    const match = PACKAGE_PATH.exec(exePath)
    if (!match) continue
    const packageFullName = match[1]
    const relative = match[2]
    const resolvedFamily = packageFamilyNameOf(packageFullName) ?? familyName
    return {
      packageName: packageFullName.split('_')[0],
      packageFamilyName: resolvedFamily,
      version: packageVersionOf(packageFullName) ?? '',
      exePath,
      aumid: buildAumid(resolvedFamily, hints.appId ?? 'App'),
      installLocation: exePath.slice(0, exePath.length - relative.length - 1),
      source: 'alias'
    }
  }
  return null
}

/**
 * 解析包形态的真实可执行文件。
 * 顺序：缓存 → 应用执行别名反查（无需 PowerShell）→ Get-AppxPackage（权威）。
 */
export function resolveMsixTargetSync(
  hints: AgentMsixHints | undefined,
  exeNames: string[] = []
): MsixTarget | null {
  if (!hints) return null
  const families = hints.packageFamilyNames ?? []
  const cached = cachedTarget(families)
  if (cached) return cached
  if (isKnownMissing(families)) return null

  const alias = targetFromAlias(hints, exeNames)
  if (alias) {
    remember(alias)
    return alias
  }

  const infos = queryAppxPackages(hints.packageNames ?? [])
  for (const info of infos) {
    if (families.length && !families.includes(info.packageFamilyName)) continue
    const target = targetFromPackageInfo(info, hints.appId)
    if (!target) continue
    remember(target)
    return target
  }

  markMissing(families)
  return null
}

function remember(target: MsixTarget): void {
  const cache = loadCache()
  const targets = (cache?.targets ?? []).filter(
    (item) => item.packageFamilyName !== target.packageFamilyName
  )
  targets.push(target)
  saveCache({
    scannedAt: Date.now(),
    targets,
    misses: (cache?.misses ?? []).filter((name) => name !== target.packageFamilyName)
  })
}

function markMissing(families: string[]): void {
  if (!families.length) return
  const cache = loadCache()
  saveCache({
    scannedAt: Date.now(),
    targets: cache?.targets ?? [],
    misses: [...new Set([...(cache?.misses ?? []), ...families])]
  })
}

/** 收集注册表里声明了包形态的条目 */
function msixManifests(): Array<{
  hints: AgentMsixHints
  exeNames: string[]
}> {
  return AGENT_MANIFESTS.filter((manifest) => manifest.msix).map((manifest) => ({
    hints: manifest.msix!,
    exeNames: manifest.executables
  }))
}

/** 后台预热包解析（应用启动时调用，避免首次探测阻塞界面） */
export function startMsixDiscovery(): Promise<void> {
  if (loading) return loading
  loading = (async () => {
    const manifests = msixManifests()
    if (manifests.length === 0) return
    const packageNames = manifests.flatMap((item) => item.hints.packageNames ?? [])
    const infos = queryAppxPackages(packageNames)
    const targets: MsixTarget[] = []
    const misses: string[] = []
    for (const { hints, exeNames } of manifests) {
      const families = hints.packageFamilyNames ?? []
      const cached = cachedTarget(families)
      if (cached) {
        targets.push(cached)
        continue
      }
      let target: MsixTarget | null = null
      for (const info of infos) {
        if (families.length && !families.includes(info.packageFamilyName)) continue
        target = targetFromPackageInfo(info, hints.appId)
        if (target) break
      }
      if (!target) target = targetFromAlias(hints, exeNames)
      if (target) targets.push(target)
      else misses.push(...families)
    }
    saveCache({ scannedAt: Date.now(), targets, misses })
    log.info('Store 包解析完成', {
      targets: targets.map((target) => target.exePath),
      misses
    })
  })().finally(() => {
    loading = null
  })
  return loading
}

/** 丢弃缓存（安装 / 卸载 Store 应用后重新解析） */
export function invalidateMsixCache(): void {
  memory = null
}
