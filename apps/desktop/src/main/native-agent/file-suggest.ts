import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  'release',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage'
])

export interface WorkspaceFileSuggestion {
  path: string
  isDir: boolean
}

/**
 * 列出工作目录下匹配 query 的文件/目录（用于 @ 提及自动补全）。
 * 限制最大遍历节点与深度，确保在大仓库中依然毫秒级返回。
 */
export function listWorkspaceFiles(
  rootDir: string,
  query = '',
  limit = 20
): WorkspaceFileSuggestion[] {
  if (!rootDir || !existsSync(rootDir)) return []
  const q = query.trim().toLowerCase().replace(/\\/g, '/')
  const results: WorkspaceFileSuggestion[] = []
  let visited = 0
  const MAX_VISITED = 2000
  const MAX_DEPTH = 5

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || visited >= MAX_VISITED || results.length >= limit * 3) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= MAX_VISITED) break
      visited++
      const name = entry.name
      if (entry.isDirectory() && IGNORED_DIRS.has(name)) continue
      const full = join(dir, name)
      const rel = relative(rootDir, full).replace(/\\/g, '/')
      if (!rel) continue

      const matched = !q || rel.toLowerCase().includes(q)
      if (matched) {
        results.push({ path: rel, isDir: entry.isDirectory() })
      }
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      }
    }
  }

  walk(rootDir, 0)

  // 优先匹配前缀与文件名较短的条目
  results.sort((a, b) => {
    if (q) {
      const aBase = a.path.split('/').pop()?.toLowerCase() ?? ''
      const bBase = b.path.split('/').pop()?.toLowerCase() ?? ''
      const aStarts = aBase.startsWith(q) ? 0 : 1
      const bStarts = bBase.startsWith(q) ? 0 : 1
      if (aStarts !== bStarts) return aStarts - bStarts
    }
    if (a.path.length !== b.path.length) return a.path.length - b.path.length
    return a.path.localeCompare(b.path)
  })

  return results.slice(0, limit)
}
