import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENT_MANIFESTS } from '@awp/registry'
import { getParser } from '@awp/parsers'
import { expandTemplate } from '../agents/detect'

export interface ArchiveSource {
  path: string
  agentId: string
  parserId: string
  kind: 'file' | 'sqlite-db'
}

/** parser 直接读 SQLite 的 Agent（不走文本解析） */
const SQLITE_PARSERS = new Set([
  'opencode',
  'zcode',
  'antigravity-gui',
  'minimax-code-gui',
  'chatgpt-gui'
])

export const MAX_SOURCE_BYTES = 64 * 1024 * 1024
export const MAX_SQLITE_BYTES = 2 * 1024 * 1024 * 1024

function toPosix(value: string): string {
  return value.replace(/\\/g, '/')
}

function globToRegExp(glob: string): RegExp {
  let out = '^'
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i]
    if (char === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`${out}$`, 'i')
}

function globBase(expanded: string): string | null {
  const posix = toPosix(expanded)
  const wildcard = posix.search(/[*?]/)
  if (wildcard === -1) return null
  const slash = posix.lastIndexOf('/', wildcard)
  if (slash <= 0) return null
  return posix.slice(0, slash)
}

async function walk(dir: string, out: string[], signal: AbortSignal, depth = 0): Promise<void> {
  signal.throwIfAborted()
  if (depth > 12) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    signal.throwIfAborted()
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full, out, signal, depth + 1)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
}

let cachedRoots: string[] = []

/** 供增量监听的根目录（glob 的第一个通配符之前的部分） */
export function archiveWatchRoots(): string[] {
  return cachedRoots
}

export async function discoverArchiveSources(signal: AbortSignal, agentFilter?: string): Promise<ArchiveSource[]> {
  const roots = new Set<string>()
  const found: ArchiveSource[] = []
  const seen = new Set<string>()

  for (const manifest of AGENT_MANIFESTS) {
    if (agentFilter && manifest.id !== agentFilter) continue
    for (const source of manifest.discover) {
      if (!source.parser) continue
      const isSqlite = SQLITE_PARSERS.has(source.parser)
      if (!isSqlite && !getParser(source.parser)) continue
      for (const template of source.globs) {
        signal.throwIfAborted()
        const expanded = expandTemplate(template)
        if (!expanded) continue
        const regex = globToRegExp(toPosix(expanded))
        const base = globBase(expanded)
        if (base) roots.add(base.replace(/\//g, '\\'))
        const files: string[] = []
        if (base) {
          const baseFs = base.replace(/\//g, '\\')
          if (existsSync(baseFs)) await walk(baseFs, files, signal)
        } else if (existsSync(expanded)) {
          files.push(expanded)
        }

        for (const file of files) {
          signal.throwIfAborted()
          if (seen.has(file.toLowerCase())) continue
          if (!regex.test(toPosix(file))) continue
          try {
            const info = await stat(file)
            const limit = isSqlite ? MAX_SQLITE_BYTES : MAX_SOURCE_BYTES
            if (!info.isFile() || info.size === 0 || info.size > limit) continue
          } catch {
            continue
          }
          seen.add(file.toLowerCase())
          found.push({
            path: file,
            agentId: manifest.id,
            parserId: source.parser,
            kind: isSqlite ? 'sqlite-db' : 'file'
          })
        }
      }
    }
  }

  signal.throwIfAborted()
  cachedRoots = [...roots]
  return found
}
