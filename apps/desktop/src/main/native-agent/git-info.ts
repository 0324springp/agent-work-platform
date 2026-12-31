import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/**
 * 向上查找 .git 目录/文件并解析 HEAD 指向的当前分支名。
 * 零子进程开销，支持 worktree / submodule 的 gitdir 指针。
 */
export function readGitBranch(startDir: string): string | null {
  try {
    let dir = resolve(startDir)
    for (let i = 0; i < 16; i++) {
      const dotGit = join(dir, '.git')
      if (existsSync(dotGit)) {
        const st = statSync(dotGit)
        let gitDir = dotGit
        if (st.isFile()) {
          const content = readFileSync(dotGit, 'utf8').trim()
          const match = content.match(/^gitdir:\s*(.+)$/i)
          if (!match) return null
          gitDir = resolve(dir, match[1].trim())
        }
        const headPath = join(gitDir, 'HEAD')
        if (!existsSync(headPath)) return null
        const head = readFileSync(headPath, 'utf8').trim()
        const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/)
        if (refMatch) return refMatch[1]
        // detached HEAD 显示短哈希
        return head.length >= 7 ? head.slice(0, 7) : head || null
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    return null
  }
  return null
}
