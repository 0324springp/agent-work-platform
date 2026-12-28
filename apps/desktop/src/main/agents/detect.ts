import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { AgentManifest, AgentRuntime } from '@awp/core'
import { AGENT_MANIFESTS } from '@awp/registry'
import { createLogger } from '../logger'
import { resolveInstallPath } from './install-paths'
import { isUsableExecutable } from './executable-file'
import { resolveMsixTargetSync } from './msix'

const log = createLogger('agents')

const PATHEXT = ['.cmd', '.exe', '.bat', '.ps1', '.com']

/** 判断候选可执行文件是不是本应用自身，避免把 AgentWorkPlatform.exe 误判为某个 Agent */
function isSelfExecutable(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  const execLower = (process.execPath || '').toLowerCase()
  if (execLower && lower === execLower) return true
  return lower.endsWith('\\agentworkplatform.exe') || lower.endsWith('/agentworkplatform.exe')
}

/** 展开 %VAR% 与 ~ */
export function expandTemplate(template: string, env: NodeJS.ProcessEnv = process.env): string {
  let result = template.startsWith('~') ? join(env.USERPROFILE ?? '', template.slice(1)) : template
  result = result.replace(/%([^%]+)%/g, (_m, name: string) => env[name] ?? env[name.toUpperCase()] ?? '')
  return result.replace(/\//g, '\\')
}

function searchDirs(): string[] {
  const env = process.env
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean)
  const extra = [
    env.APPDATA ? join(env.APPDATA, 'npm') : '',
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'pnpm') : '',
    env.USERPROFILE ? join(env.USERPROFILE, 'AppData', 'Roaming', 'npm') : ''
  ]
  return [...dirs, ...extra.filter(Boolean)]
}

/** 在 PATH 与常见 npm 全局目录里查找可执行文件 */
export function resolveExecutable(name: string): string | null {
  if (!name) return null
  const hasExt = PATHEXT.some((ext) => name.toLowerCase().endsWith(ext))
  const candidates = hasExt ? [name] : PATHEXT.map((ext) => `${name}${ext}`)
  for (const dir of searchDirs()) {
    for (const candidate of candidates) {
      const full = join(dir, candidate)
      if (!isSelfExecutable(full) && isUsableExecutable(full)) return full
    }
  }
  return null
}

function readVersion(exePath: string, args: string[]): string | null {
  try {
    const result = spawnSync(exePath, args, {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
      shell: /\.(cmd|bat)$/i.test(exePath)
    })
    const raw = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    if (!raw) return null
    const firstLine = raw.split(/\r?\n/).find((line) => line.trim().length > 0)
    return firstLine ? firstLine.trim().slice(0, 120) : null
  } catch (error) {
    log.debug('读取版本失败', { exePath, error: String(error) })
    return null
  }
}

function detectOne(manifest: AgentManifest): AgentRuntime {
  const base: Omit<AgentRuntime, 'resolvedPath' | 'resolvedVersion' | 'available' | 'detectedVia'> = manifest

  // 包形态（Microsoft Store / MSIX）：必须解析出包目录里的真实 exe。
  // 应用执行别名不是可执行文件，拿它当 resolvedPath 只会得到「装了但拉不起来」。
  if (manifest.msix) {
    const target = resolveMsixTargetSync(manifest.msix, manifest.executables)
    if (target) {
      return {
        ...base,
        resolvedPath: target.exePath,
        resolvedVersion: target.version || null,
        available: true,
        detectedVia: 'msix',
        msixTarget: target,
        note:
          'Microsoft Store 包 ' +
          target.packageName +
          (target.version ? ' ' + target.version : '') +
          '：真实可执行文件在受保护包目录（' +
          (target.source === 'alias' ? '经应用执行别名反查' : 'Get-AppxPackage 解析') +
          '），直接启动该 exe；应用执行别名只是转发壳'
      }
    }
    // 解析不到真实 exe：只有数据目录也算装过，但要如实说明不能直接启动
    for (const template of manifest.installHints.appDataDirs) {
      const p = expandTemplate(template)
      if (p && existsSync(p)) {
        return {
          ...base,
          resolvedPath: null,
          resolvedVersion: null,
          available: true,
          detectedVia: 'appdata',
          msixTarget: null,
          note:
            'Microsoft Store 包 ' +
            (manifest.msix.packageNames.join(' / ') || '未知包名') +
            ' 未解析到真实可执行文件：只检测到数据目录，暂不能直接启动'
        }
      }
    }
    return {
      ...base,
      resolvedPath: null,
      resolvedVersion: null,
      available: false,
      detectedVia: 'none',
      msixTarget: null
    }
  }

  // CLI：按可执行文件名探测
  for (const name of manifest.executables) {
    const found = resolveExecutable(name)
    if (found) {
      return {
        ...base,
        resolvedPath: found,
        resolvedVersion: readVersion(found, manifest.versionArgs),
        available: true,
        detectedVia: 'path'
      }
    }
  }

  // 显式路径
  for (const template of manifest.installHints.appPaths) {
    const p = expandTemplate(template)
    // 别名与 0 字节文件不是可执行文件，不能当 resolvedPath
    if (p && !isSelfExecutable(p) && isUsableExecutable(p)) {
      return {
        ...base,
        resolvedPath: p,
        resolvedVersion: null,
        available: true,
        detectedVia: 'appdata'
      }
    }
  }

  // 注册表 / 开始菜单扫描（跨机器安装路径，不依赖本机硬编码）
  const installed = resolveInstallPath(manifest)
  if (installed && !isSelfExecutable(installed)) {
    return {
      ...base,
      resolvedPath: installed,
      resolvedVersion: null,
      available: true,
      detectedVia: 'registry',
      note: '通过注册表 / 开始菜单定位安装路径'
    }
  }

  // 仅 GUI 允许凭数据目录兜底判定为已安装（CLI 共享 %APPDATA%/npm 等目录，只看目录会严重误报）
  if (manifest.kind === 'gui') {
    for (const template of manifest.installHints.appDataDirs) {
      const p = expandTemplate(template)
      if (p && existsSync(p)) {
        return {
          ...base,
          resolvedPath: null,
          resolvedVersion: null,
          available: true,
          detectedVia: 'appdata',
          note: '通过数据目录判定为已安装'
        }
      }
    }
  }

  return {
    ...base,
    resolvedPath: null,
    resolvedVersion: null,
    available: false,
    detectedVia: 'none'
  }
}

let cache: { at: number; agents: AgentRuntime[] } | null = null
const TTL = 30_000

export function detectAgents(force = false): AgentRuntime[] {
  if (!force && cache && Date.now() - cache.at < TTL) return cache.agents
  const agents = AGENT_MANIFESTS.map(detectOne)
  cache = { at: Date.now(), agents }
  log.info('Agent 探测完成', {
    available: agents.filter((a) => a.available).map((a) => a.id),
    paths: Object.fromEntries(
      agents.filter((a) => a.resolvedPath).map((a) => [a.id, a.resolvedPath])
    )
  })
  return agents
}

export function getAgent(id: string): AgentRuntime | null {
  return detectAgents().find((agent) => agent.id === id) ?? null
}

/** 安装索引刷新后清掉探测缓存，下一次查询重新解析路径 */
export function invalidateAgentCache(): void {
  cache = null
}
