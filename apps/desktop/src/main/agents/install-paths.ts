import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, dirname, extname, join } from 'node:path'
import type { AgentManifest } from '@awp/core'
import { getDataDir } from '../env'
import { createLogger } from '../logger'

const log = createLogger('install-paths')

/** 注册表 / 开始菜单扫描结果，用于跨机器定位 GUI 应用的安装路径 */
export interface InstallIndex {
  scannedAt: number
  appPaths: Array<{ name: string; path: string }>
  programs: Array<{
    name: string
    icon?: string
    install?: string
    uninstall?: string
  }>
  shortcuts: Array<{ name: string; path: string }>
}

const CACHE_FILE = 'install-index.json'
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SCAN_TIMEOUT_MS = 20_000

/** 从可执行文件名 / 展示名里提取用于匹配的规范化 token */
function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.exe$/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
}

/** 路径可能带引号、`%VAR%`、命令行参数或 `,0` 图标索引 */
export function cleanPath(value: string | undefined | null): string | null {
  if (!value) return null
  let text = value.trim()
  if (text.startsWith('"')) {
    const end = text.indexOf('"', 1)
    if (end > 1) text = text.slice(1, end)
  } else {
    const comma = text.lastIndexOf(',')
    if (comma > 2 && /^\d+$/.test(text.slice(comma + 1))) text = text.slice(0, comma)
    text = text.split(/\s+\/[a-z]/i)[0]
  }
  text = text.replace(/%([^%]+)%/g, (_m, name: string) => process.env[name] ?? '')
  if (text.startsWith('~')) text = join(process.env.USERPROFILE ?? '', text.slice(1))
  return text.trim() || null
}

function isValidFile(path: string | null): path is string {
  if (!path) return false
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function cachePath(): string {
  return join(getDataDir(), CACHE_FILE)
}

function readCache(): InstallIndex | null {
  try {
    const raw = readFileSync(cachePath(), 'utf8')
    const parsed = JSON.parse(raw) as InstallIndex
    if (!Array.isArray(parsed.appPaths) || !Array.isArray(parsed.programs)) return null
    if (!Array.isArray(parsed.shortcuts)) parsed.shortcuts = []
    return parsed
  } catch {
    return null
  }
}

function writeCache(index: InstallIndex): void {
  try {
    writeFileSync(cachePath(), JSON.stringify(index), 'utf8')
  } catch (error) {
    log.debug('写入安装索引缓存失败', { error: String(error) })
  }
}

let index: InstallIndex | null = null
let loading: Promise<InstallIndex | null> | null = null

/** 同步取缓存（首次调用读磁盘），未扫描时返回 null */
export function getInstallIndex(): InstallIndex | null {
  if (index) return index
  index = readCache()
  if (index && Date.now() - index.scannedAt > CACHE_TTL_MS) {
    log.info('安装索引已过期，等待后台刷新', { scannedAt: index.scannedAt })
  }
  return index
}

const SCAN_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$result = [ordered]@{ appPaths = @(); programs = @(); shortcuts = @() }

$appPathKeys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*'
)
foreach ($key in $appPathKeys) {
  Get-ItemProperty $key | ForEach-Object {
    $value = $_.'(default)'
    if ($value) { $result.appPaths += @{ name = $_.PSChildName; path = $value } }
  }
}

$uninstallKeys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
Get-ItemProperty $uninstallKeys | ForEach-Object {
  if ($_.DisplayName) {
    $result.programs += @{
      name = [string]$_.DisplayName
      icon = [string]$_.DisplayIcon
      install = [string]$_.InstallLocation
      uninstall = [string]$_.UninstallString
    }
  }
}

$shortcutDirs = @(
  (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
)
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in $shortcutDirs) {
  Get-ChildItem $dir -Recurse -Filter *.lnk | ForEach-Object {
    $target = $shell.CreateShortcut($_.FullName).TargetPath
    if ($target) { $result.shortcuts += @{ name = $_.BaseName; path = $target } }
  }
}

$result | ConvertTo-Json -Depth 4 -Compress
`

function runScan(): Promise<InstallIndex | null> {
  return new Promise((resolve) => {
    const script = Buffer.from(SCAN_SCRIPT, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill()
      log.warn('安装索引扫描超时')
    }, SCAN_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      log.warn('安装索引扫描失败', { error: String(error) })
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(stdout.trim()) as Omit<InstallIndex, 'scannedAt'>
        const result: InstallIndex = {
          scannedAt: Date.now(),
          appPaths: Array.isArray(parsed.appPaths) ? parsed.appPaths : [],
          programs: Array.isArray(parsed.programs) ? parsed.programs : [],
          shortcuts: Array.isArray(parsed.shortcuts) ? parsed.shortcuts : []
        }
        index = result
        writeCache(result)
        log.info('安装索引扫描完成', {
          appPaths: result.appPaths.length,
          programs: result.programs.length,
          shortcuts: result.shortcuts.length
        })
        resolve(result)
      } catch (error) {
        log.warn('解析安装索引失败', { error: String(error) })
        resolve(null)
      }
    })
  })
}

/** 后台刷新安装索引（应用启动时调用；并发调用复用同一个任务） */
export function startInstallDiscovery(): Promise<InstallIndex | null> {
  if (loading) return loading
  loading = runScan().finally(() => {
    loading = null
  })
  return loading
}

const HELPER_EXE = /(uninstall|unins|update|upgrade|repair|setup|install|crash|helper|elevate|launcher|feedback|report)/i

function listExeCandidates(dir: string): string[] {
  if (!dir || !existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.exe'))
      .map((name) => join(dir, name))
      .filter(isValidFile)
  } catch {
    return []
  }
}

/** 在目录里挑最像主程序的 exe：优先与 token 完全匹配，其次包含，排除卸载 / 更新类 */
function pickExe(dir: string | null, tokens: string[]): string | null {
  if (!dir) return null
  const candidates = listExeCandidates(dir).filter(
    (file) => !HELPER_EXE.test(basename(file, extname(file)))
  )
  let best: { path: string; score: number } | null = null
  for (const file of candidates) {
    const name = normalize(basename(file))
    let score = 0
    for (const token of tokens) {
      if (!token) continue
      if (name === token) score = Math.max(score, 100)
      else if (name.includes(token) || token.includes(name)) score = Math.max(score, 60)
    }
    if (score === 0) score = 10
    if (!best || score > best.score) best = { path: file, score }
  }
  return best?.path ?? null
}

function tokensOf(manifest: AgentManifest): string[] {
  return [
    ...manifest.executables,
    ...manifest.installHints.registryNames,
    manifest.name,
    ...(manifest.window?.processNames ?? [])
  ]
    .map(normalize)
    .filter((token, i, all) => token.length > 1 && all.indexOf(token) === i)
}

function dirOfRegistryPath(value: string | undefined): string | null {
  const cleaned = cleanPath(value)
  if (!cleaned) return null
  return dirname(cleaned)
}

function shortcutTarget(path: string, tokens: string[]): string | null {
  if (!isValidFile(path)) return null
  const name = basename(path)
  if (!HELPER_EXE.test(name)) return path
  // 启动器 / 更新器：回到上一级目录找真正的主程序
  return pickExe(dirname(path), tokens) ?? pickExe(dirname(dirname(path)), tokens)
}

/**
 * 解析 GUI 应用安装路径：
 * 1. 注册表 App Paths
 * 2. 卸载项（DisplayIcon / InstallLocation / UninstallString）
 * 3. 开始菜单快捷方式（含启动器回退）
 */
export function resolveInstallPath(manifest: AgentManifest): string | null {
  const data = getInstallIndex()
  if (!data) return null
  const tokens = tokensOf(manifest)
  const names = new Set(tokens)

  // 1) App Paths
  for (const entry of data.appPaths) {
    if (!names.has(normalize(entry.name))) continue
    const path = cleanPath(entry.path)
    if (isValidFile(path)) return path
  }

  // 2) 卸载项
  for (const program of data.programs) {
    const normalized = normalize(program.name)
    if (!tokens.some((token) => normalized.includes(token))) continue
    const iconPath = cleanPath(program.icon)
    if (
      isValidFile(iconPath) &&
      extname(iconPath).toLowerCase() === '.exe' &&
      !HELPER_EXE.test(basename(iconPath))
    ) {
      return iconPath
    }
    const installDir =
      cleanPath(program.install) ?? dirOfRegistryPath(program.uninstall) ?? dirOfRegistryPath(program.icon)
    const picked = pickExe(installDir, tokens)
    if (picked) return picked
  }

  // 3) 开始菜单
  for (const shortcut of data.shortcuts) {
    const normalized = normalize(shortcut.name)
    if (normalized.length < 2) continue
    if (!tokens.some((token) => normalized.includes(token) || token.includes(normalized))) continue
    const target = shortcutTarget(shortcut.path, tokens)
    if (target) return target
  }

  return null
}
