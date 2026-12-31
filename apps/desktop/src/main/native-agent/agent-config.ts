import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type {
  AgentDirOverview,
  AgentExtensionCommand,
  AgentMcpServer,
  PiResourceItem
} from '@awp/core'
import { getDataDir } from '../env'
import { getSetting, setSetting } from '../db/repositories'

const USE_GLOBAL_PI_DIR_KEY = 'nativeAgent.useGlobalPiDir'

export function readUseGlobalPiDir(): boolean {
  try {
    return getSetting(USE_GLOBAL_PI_DIR_KEY) === '1'
  } catch {
    return false
  }
}

export function writeUseGlobalPiDir(enabled: boolean): boolean {
  setSetting(USE_GLOBAL_PI_DIR_KEY, enabled ? '1' : '0')
  return enabled
}

export function getPiAgentRootDir(): string {
  const dir = join(getDataDir(), 'native-agent')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getPiAgentConfigDir(): string {
  if (readUseGlobalPiDir()) {
    const globalDir = join(homedir(), '.pi', 'agent')
    mkdirSync(globalDir, { recursive: true })
    return globalDir
  }
  const dir = join(getPiAgentRootDir(), 'pi-agent')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getPiSessionsDir(): string {
  const dir = join(getPiAgentRootDir(), 'sessions')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function ensurePiConfigSubdir(
  sub: 'root' | 'skills' | 'agents' | 'extensions' | 'sessions' = 'root'
): string {
  if (sub === 'sessions') return getPiSessionsDir()
  const base = getPiAgentConfigDir()
  if (sub === 'root') return base
  const target = join(base, sub)
  mkdirSync(target, { recursive: true })
  return target
}

function parseSimpleFrontmatterDesc(content: string): string | undefined {
  const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return undefined
  const descLine = match[1].match(/^description\s*:\s*(.+)$/m)
  return descLine ? descLine[1].trim().replace(/^["']|["']$/g, '') : undefined
}

function scanSkills(dir: string): PiResourceItem[] {
  if (!existsSync(dir)) return []
  const items: PiResourceItem[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const skillMd = join(dir, entry.name, 'SKILL.md')
      let description: string | undefined
      if (existsSync(skillMd)) {
        description = parseSimpleFrontmatterDesc(readFileSync(skillMd, 'utf8').slice(0, 2048))
      }
      items.push({
        id: entry.name,
        name: entry.name,
        path: join(dir, entry.name),
        description,
        kind: 'skill'
      })
    }
  } catch {
    return []
  }
  return items
}

function scanFlatResources(dir: string, kind: 'agent' | 'extension'): PiResourceItem[] {
  if (!existsSync(dir)) return []
  const items: PiResourceItem[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      items.push({
        id: entry.name,
        name: entry.name.replace(/\.(md|json|ts|js|mjs)$/i, ''),
        path: full,
        kind
      })
    }
  } catch {
    return []
  }
  return items
}

function getMcpJsonPath(): string {
  return join(getPiAgentConfigDir(), 'mcp.json')
}

function readMcpServers(): AgentMcpServer[] {
  const file = getMcpJsonPath()
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      mcpServers?: Record<
        string,
        { command?: string; args?: string[]; url?: string; disabled?: boolean }
      >
    }
    const map = raw.mcpServers ?? {}
    return Object.entries(map).map(([name, cfg]) => ({
      name,
      command: cfg.command ?? '',
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
      url: cfg.url,
      enabled: cfg.disabled !== true
    }))
  } catch {
    return []
  }
}

export function saveMcpServers(servers: AgentMcpServer[]): AgentMcpServer[] {
  const file = getMcpJsonPath()
  const mcpServers: Record<
    string,
    { command?: string; args?: string[]; url?: string; disabled?: boolean }
  > = {}
  for (const s of servers) {
    const key = s.name.trim()
    if (!key) continue
    mcpServers[key] = {
      ...(s.url ? { url: s.url.trim() } : { command: s.command.trim(), args: s.args }),
      ...(s.enabled ? {} : { disabled: true })
    }
  }
  writeFileSync(file, JSON.stringify({ mcpServers }, null, 2), 'utf8')
  return readMcpServers()
}

export function getAgentDirOverview(): AgentDirOverview {
  const agentDir = getPiAgentConfigDir()
  const sessionsDir = getPiSessionsDir()
  return {
    agentDir,
    sessionsDir,
    skills: scanSkills(join(agentDir, 'skills')),
    agents: scanFlatResources(join(agentDir, 'agents'), 'agent'),
    extensions: scanFlatResources(join(agentDir, 'extensions'), 'extension'),
    mcpServers: readMcpServers()
  }
}

/**
 * 发现隔离目录 pi-agent/extensions 下所有已加载扩展注册的斜杠命令。
 */
export async function listExtensionCommands(cwd?: string): Promise<AgentExtensionCommand[]> {
  const agentDir = getPiAgentConfigDir()
  const workDir = cwd && existsSync(cwd) ? cwd : agentDir
  const { DefaultResourceLoader } = await import('@earendil-works/pi-coding-agent')
  const loader = new DefaultResourceLoader({ cwd: workDir, agentDir })
  await loader.reload()
  const { extensions } = loader.getExtensions()

  const seen = new Set<string>()
  const commands: AgentExtensionCommand[] = []
  for (const ext of extensions) {
    for (const [name, def] of ext.commands.entries()) {
      if (seen.has(name)) continue
      seen.add(name)
      commands.push({
        name,
        description: def.description || '扩展命令'
      })
    }
  }
  commands.sort((a, b) => a.name.localeCompare(b.name))
  return commands
}

/**
 * 若导入源位于 node_modules 树内，自动递归复制其 package.json dependencies 中
 * 可在父级 node_modules 找到的运行时依赖（避免像 @bacnh85/pi-plan 缺子依赖）。
 */
function copyNodeModulesDeps(sourceDir: string, targetDir: string): void {
  const visited = new Set<string>()
  const findPkgDir = (fromDir: string, pkgName: string): string | null => {
    let cur = fromDir
    for (let i = 0; i < 8; i++) {
      const candidate = join(cur, 'node_modules', ...pkgName.split('/'))
      if (existsSync(candidate)) return candidate
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return null
  }

  const walk = (pkgDir: string): void => {
    const pkgJsonPath = join(pkgDir, 'package.json')
    if (!existsSync(pkgJsonPath)) return
    let deps: Record<string, string> = {}
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>
      }
      deps = parsed.dependencies ?? {}
    } catch {
      return
    }
    for (const depName of Object.keys(deps)) {
      if (visited.has(depName)) continue
      visited.add(depName)
      const depSrc = findPkgDir(pkgDir, depName)
      if (!depSrc) continue
      const depDst = join(targetDir, 'node_modules', ...depName.split('/'))
      mkdirSync(dirname(depDst), { recursive: true })
      cpSync(depSrc, depDst, { recursive: true, force: true })
      walk(depSrc)
    }
  }

  walk(sourceDir)
}

export function importLocalResource(
  kind: 'skill' | 'extension',
  sourcePath: string
): { ok: boolean; name?: string; error?: string } {
  try {
    if (!existsSync(sourcePath)) {
      return { ok: false, error: '所选路径不存在' }
    }
    const targetRoot = ensurePiConfigSubdir(kind === 'skill' ? 'skills' : 'extensions')
    const rawName = basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, '_')
    const targetPath = join(targetRoot, rawName)
    const st = statSync(sourcePath)

    if (st.isDirectory()) {
      cpSync(sourcePath, targetPath, { recursive: true, force: true })
      if (kind === 'extension') {
        copyNodeModulesDeps(sourcePath, targetPath)
      }
    } else {
      cpSync(sourcePath, targetPath, { force: true })
    }
    return { ok: true, name: rawName }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function removeLocalResource(
  kind: 'skill' | 'agent' | 'extension',
  id: string
): void {
  const safeId = basename(id)
  if (!safeId || safeId !== id || safeId === '.' || safeId === '..') {
    throw new Error('非法的资源 ID')
  }
  const sub = kind === 'skill' ? 'skills' : kind === 'agent' ? 'agents' : 'extensions'
  const target = join(ensurePiConfigSubdir(sub), safeId)
  if (existsSync(target)) {
    rmSync(target, { recursive: true, force: true })
  }
}
