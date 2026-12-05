import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import type { GitRepo } from '@awp/core'
import { getDb } from '../db/index'
import { createLogger } from '../logger'

const log = createLogger('git-repos')

/**
 * 归一化路径：小写 + 正斜杠。
 * 同一目录不能因为大小写或分隔符不同而派生出两个 id。
 */
function normalize(path: string): string {
  return resolve(path).replace(/\\/g, '/').toLowerCase()
}

/**
 * 仓库 id = 归一化绝对路径的哈希。
 * 渲染层只持有这个 id，无法构造出指向未登记目录的 id。
 */
export function repoIdFor(path: string): string {
  return createHash('sha256').update(normalize(path)).digest('hex').slice(0, 16)
}

/**
 * 允许操作的仓库白名单，来源全部在主进程：
 * - 用户登记的工作区
 * - 产生过 git 改动的 ChangeSet
 * - 正在运行的会话所在目录
 *
 * 每次调用都重新从数据库推导，渲染层无法凭空构造 id。
 */
export function listGitRepos(): GitRepo[] {
  const db = getDb()
  const map = new Map<string, GitRepo>()

  const add = (path: string | null, name: string | null): void => {
    if (!path) return
    const abs = resolve(path)
    const key = normalize(abs)
    if (map.has(key)) return
    map.set(key, {
      id: repoIdFor(abs),
      path: abs,
      name: name?.trim() || basename(abs) || abs
    })
  }

  const workspaces = db
    .prepare("SELECT path, name FROM workspaces WHERE origin = 'user' ORDER BY last_opened_at DESC")
    .all() as Array<{ path: string; name: string }>
  for (const workspace of workspaces) add(workspace.path, workspace.name)

  const changeSets = db
    .prepare("SELECT repo_root, title FROM change_sets WHERE source = 'git' ORDER BY last_active_at DESC")
    .all() as Array<{ repo_root: string; title: string | null }>
  for (const set of changeSets) add(set.repo_root, set.title)

  const sessions = db
    .prepare("SELECT cwd, title FROM sessions WHERE status = 'running'")
    .all() as Array<{ cwd: string; title: string }>
  for (const session of sessions) add(session.cwd, session.title)

  return [...map.values()]
}

/**
 * 把渲染层回传的 id 解析回本机绝对路径。
 * 不在白名单里一律拒绝 —— 这是 git 写操作唯一的入口。
 */
export function resolveRepoPath(repoId: string): string {
  const repo = listGitRepos().find((item) => item.id === repoId)
  if (!repo) {
    log.warn('拒绝未登记的仓库操作', { repoId })
    throw new Error('未登记的仓库，无法操作')
  }
  return repo.path
}
