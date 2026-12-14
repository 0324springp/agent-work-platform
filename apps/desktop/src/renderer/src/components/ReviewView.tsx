import { useEffect, useMemo, useState } from 'react'
import type {
  ChangeFile,
  ChangeSet,
  ChangeSetDetail,
  GitFileDiff,
  GitRepo,
  GitStatus
} from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, runConfirmed, useApp } from '../store'
import { FileTree, type TreeFile } from './FileTree'

const FILE_STATUS_LABEL: Record<ChangeFile['status'], string> = {
  added: '写入',
  modified: '编辑',
  deleted: '删除',
  renamed: '重命名'
}

const FILE_TAG_CLASS: Record<ChangeFile['status'], string> = {
  added: 'bg-[var(--bg-success)] text-emerald-300',
  modified: 'bg-[var(--bg-info-soft)] text-sky-300',
  deleted: 'bg-[var(--bg-danger)] text-rose-300',
  renamed: 'bg-[var(--bg-violet-soft)] text-violet-300'
}

const REVIEW_DOT: Record<ChangeFile['reviewed'], string> = {
  pending: 'bg-amber-400',
  accepted: 'bg-emerald-400',
  reverted: 'bg-rose-400'
}

const GIT_STATUS_CLASS: Record<string, string> = {
  U: 'text-emerald-400',
  A: 'text-emerald-400',
  M: 'text-amber-300',
  D: 'text-rose-400',
  R: 'text-sky-300',
  C: 'text-violet-300'
}

function relativeTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ts).toLocaleString()
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/')
  return index > 0 ? path.slice(0, index) : ''
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

/** 把 patch 拆成 header + 多个 hunk，便于逐 hunk 渲染与操作 */
function splitPatch(patch: string): { header: string[]; hunks: string[][] } {
  const header: string[] = []
  const hunks: string[][] = []
  let current: string[] | null = null
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@ ')) {
      if (current) hunks.push(current)
      current = [line]
    } else if (current) {
      current.push(line)
    } else {
      header.push(line)
    }
  }
  if (current) hunks.push(current)
  return { header, hunks }
}

function PatchLines({
  patch,
  file,
  onHunk
}: {
  patch: string
  file?: ChangeFile
  onHunk?: (index: number, action: 'accept' | 'revert') => void
}) {
  const parsed = useMemo(() => splitPatch(patch), [patch])
  const canHunk = file && (file.status === 'modified' || file.status === 'renamed')
  return (
    <div className="max-h-[52vh] overflow-auto">
      <pre className="p-0 text-[11px] leading-[1.55]">
        {parsed.header.map((line, i) => (
          <div key={`h-${i}`} className="px-3 text-slate-600">
            {line}
          </div>
        ))}
        {parsed.hunks.map((hunk, index) => {
          const meta = file?.hunks.find((item) => item.index === index)
          const status = meta?.status ?? 'pending'
          return (
            <div
              key={`k-${index}`}
              className={cn('border-t border-[var(--border-subtle)]', status === 'reverted' && 'opacity-50')}
            >
              <div className="flex items-center gap-2 bg-[var(--bg-subbar)] px-3 py-1">
                <span className="font-mono text-[10.5px] text-sky-400">{hunk[0]}</span>
                {meta && (
                  <span className="text-[10px] text-slate-600">
                    +{meta.additions} / -{meta.deletions}
                  </span>
                )}
                {status !== 'pending' && (
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 text-[9.5px]',
                      status === 'accepted'
                        ? 'bg-[var(--bg-success)] text-emerald-300'
                        : 'bg-[var(--bg-danger)] text-rose-300'
                    )}
                  >
                    {status === 'accepted' ? '已接受' : '已回滚'}
                  </span>
                )}
                {canHunk && onHunk && (
                  <span className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onHunk(index, 'accept')}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-[var(--bg-success)] hover:text-emerald-300"
                    >
                      接受
                    </button>
                    <button
                      type="button"
                      onClick={() => onHunk(index, 'revert')}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-[var(--bg-danger)] hover:text-rose-300"
                    >
                      回滚
                    </button>
                  </span>
                )}
              </div>
              {hunk.slice(1).map((line, i) => {
                const color = line.startsWith('+')
                  ? 'text-emerald-300/90 bg-emerald-500/5'
                  : line.startsWith('-')
                    ? 'text-rose-300/90 bg-rose-500/5'
                    : 'text-slate-500'
                return (
                  <div key={`l-${i}`} className={cn('whitespace-pre-wrap px-3', color)}>
                    {line || ' '}
                  </div>
                )
              })}
            </div>
          )
        })}
      </pre>
    </div>
  )
}

export function ReviewView() {
  const { agents, workspaces, sessions, openSession, openHistory, activeId } = useApp()
  const [tab, setTab] = useState<'git' | 'turn'>('git')
  const [sets, setSets] = useState<ChangeSet[]>([])
  const [detail, setDetail] = useState<ChangeSetDetail | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedFileId, setSelectedFileId] = useState<number | null>(null)
  const [filter, setFilter] = useState<'all' | ChangeFile['status']>('all')
  const [projectId, setProjectId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [gitRepoId, setGitRepoId] = useState('')
  const [gitRepos, setGitRepos] = useState<GitRepo[]>([])
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null)
  const [gitPath, setGitPath] = useState<string | null>(null)
  const [gitDiff, setGitDiff] = useState<GitFileDiff | null>(null)
  const [gitMessage, setGitMessage] = useState('')

  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeId) ?? null,
    [sessions, activeId]
  )

  /**
   * 这个改动集合能不能接受 / 回滚。
   * git 与非 Git 快照都可以；归档与 WorkBuddy 的历史快照是只读的。
   */
  const revertible =
    detail?.set.source === 'git' || detail?.set.source === 'snapshot'

  /** 本轮文件只展示当前项目内的改动；WorkBuddy 等无 workspaceId 的历史集合在「全部项目」下可见 */
  const scopedSets = useMemo(
    () => (projectId ? sets.filter((set) => set.workspaceId === projectId) : sets),
    [sets, projectId]
  )

  const loadSets = async (): Promise<void> => {
    const next = await window.awp.changes.list()
    setSets(next)
  }

  // 打开某个会话时，自动切到该会话所属项目
  useEffect(() => {
    if (activeSession?.workspaceId) setProjectId(activeSession.workspaceId)
  }, [activeSession?.workspaceId])

  // 选中项必须属于当前项目；当前会话有改动时优先显示当前会话
  useEffect(() => {
    if (activeSession) {
      const current = sets.find((set) => set.sessionId === activeSession.id)
      setSelectedId(current?.id ?? null)
      return
    }
    setSelectedId((selected) => {
      if (selected && scopedSets.some((set) => set.id === selected)) return selected
      return scopedSets[0]?.id ?? null
    })
  }, [activeSession, scopedSets, sets])

  useEffect(() => {
    void loadSets()
    const off = window.awp.onChangesChanged(() => {
      void loadSets()
      if (gitRepoId) void loadGit(gitRepoId)
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gitRepoId])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    let alive = true
    void window.awp.changes.get(selectedId).then((next) => {
      if (!alive) return
      setDetail(next)
      setSelectedFileId((current) => {
        if (current && next?.files.some((file) => file.id === current)) return current
        return next?.files[0]?.id ?? null
      })
    })
    return () => {
      alive = false
    }
  }, [selectedId])

  // 仓库列表由主进程下发：渲染层只拿到 id，不接触可执行的路径
  useEffect(() => {
    let alive = true
    void window.awp.git.repos().then((next) => {
      if (alive) setGitRepos(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const loadGit = async (repoId: string): Promise<void> => {
    if (!repoId) return
    setError(null)
    setGitRepoId(repoId)
    try {
      const status = await window.awp.git.status(repoId)
      setGitStatus(status)
      setGitPath((current) => {
        if (current && status.files.some((file) => file.path === current)) return current
        return status.files[0]?.path ?? null
      })
    } catch (err) {
      setGitStatus(null)
      setGitDiff(null)
      setError(String(err))
    }
  }

  useEffect(() => {
    if (tab !== 'git') return
    if (gitRepoId) return
    const preferred =
      detail?.set.repoRoot ||
      detail?.set.cwd ||
      sessions.find((session) => session.id === activeId)?.cwd ||
      sessions.find((session) => session.status === 'running')?.cwd ||
      workspaces[0]?.path
    if (!preferred) return
    const target = normalizePath(preferred)
    const repo = gitRepos.find((item) => normalizePath(item.path) === target)
    if (repo) void loadGit(repo.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, detail, sessions, workspaces, activeId, gitRepos])

  useEffect(() => {
    if (!gitPath || !gitStatus) {
      setGitDiff(null)
      return
    }
    let alive = true
    void window.awp.git.diff(gitRepoId, gitPath).then((next) => {
      if (alive) setGitDiff(next)
    })
    return () => {
      alive = false
    }
  }, [gitPath, gitStatus, gitRepoId])

  const files = useMemo(() => {
    if (!detail) return []
    return filter === 'all'
      ? detail.files
      : detail.files.filter((file) => file.status === filter)
  }, [detail, filter])

  const counts = useMemo(() => {
    const result: Record<'all' | ChangeFile['status'], number> = {
      all: detail?.files.length ?? 0,
      added: 0,
      modified: 0,
      deleted: 0,
      renamed: 0
    }
    for (const file of detail?.files ?? []) result[file.status] += 1
    return result
  }, [detail])

  const selectedFile = detail?.files.find((file) => file.id === selectedFileId) ?? null

  const run = async (task: () => Promise<ChangeSetDetail | null>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await task()
      if (next) {
        setDetail(next)
        setSets((current) => current.map((item) => (item.id === next.set.id ? next.set : item)))
        setSelectedFileId((current) => {
          if (current && next.files.some((file) => file.id === current)) return current
          return next.files[0]?.id ?? null
        })
      }
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }

  const turnFiles: TreeFile[] = files.map((file) => ({
    path: file.path,
    hint: dirname(file.path),
    iconText: file.status === 'added' ? 'W' : file.status === 'deleted' ? 'D' : 'M',
    iconClassName: FILE_TAG_CLASS[file.status],
    right: (
      <span className="flex items-center gap-2">
        <span className={cn('rounded px-1 py-0.5 text-[9.5px]', FILE_TAG_CLASS[file.status])}>
          {FILE_STATUS_LABEL[file.status]}
        </span>
        <span
          className={cn('size-1.5 rounded-full', REVIEW_DOT[file.reviewed])}
          title={file.reviewed}
        />
      </span>
    )
  }))

  const gitFiles: TreeFile[] = (gitStatus?.files ?? []).map((file) => ({
    path: file.path,
    hint: file.oldPath ? `${file.oldPath} →` : dirname(file.path),
    iconText: file.code,
    iconClassName: 'bg-[var(--bg-button)] text-slate-400',
    right: (
      <span className={cn('font-mono text-[10.5px]', GIT_STATUS_CLASS[file.code] ?? 'text-slate-400')}>
        {file.code}
      </span>
    )
  }))

  const commit = async (): Promise<void> => {
    if (!gitStatus || !gitMessage.trim()) return
    if (
      !window.confirm(
        `将提交「${gitStatus.repoRoot}」下全部 ${gitStatus.files.length} 个改动，确定继续？`
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await runConfirmed(() =>
        window.awp.git.commit(gitRepoId, gitMessage.trim())
      )
      if (!result.ok) setError(result.summary)
      else setGitMessage('')
      await loadGit(gitRepoId)
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }

  const revertGitFile = async (): Promise<void> => {
    if (!gitStatus || !gitPath) return
    if (!window.confirm(`撤销「${gitPath}」的全部未提交改动？`)) return
    setBusy(true)
    setError(null)
    try {
      await runConfirmed(() => window.awp.git.revertFile(gitRepoId, gitPath))
      await loadGit(gitRepoId)
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-default)] px-3">
        <div className="flex rounded-md bg-[var(--bg-inset)] p-0.5">
          <button
            type="button"
            onClick={() => setTab('git')}
            className={cn(
              'rounded px-3 py-1 text-[11.5px] transition-colors',
              tab === 'git' ? 'bg-[var(--bg-button)] text-slate-100' : 'text-slate-500 hover:text-slate-300'
            )}
          >
            Git
          </button>
          <button
            type="button"
            onClick={() => setTab('turn')}
            className={cn(
              'rounded px-3 py-1 text-[11.5px] transition-colors',
              tab === 'turn' ? 'bg-[var(--bg-button)] text-slate-100' : 'text-slate-500 hover:text-slate-300'
            )}
          >
            本轮文件
          </button>
        </div>
        <span className="truncate text-[10.5px] text-slate-600">
          {tab === 'git'
            ? gitStatus
              ? `${gitStatus.repoRoot} · ${gitStatus.branch}`
              : '选择仓库后查看未提交改动'
            : detail
              ? `${detail.set.sessionTitle} · ${relativeTime(detail.set.lastActiveAt)}`
              : activeSession
                ? `当前会话 · ${activeSession.title}`
                : '选择项目 / 会话查看改动'}
        </span>
        {tab === 'git' ? (
          <span className="ml-auto flex items-center gap-2">
            <select
              value={gitRepoId}
              onChange={(event) => {
                const value = event.target.value
                setGitStatus(null)
                setGitPath(null)
                setGitDiff(null)
                void loadGit(value)
              }}
              className="max-w-[240px] rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-[11px] text-slate-300"
            >
              <option value="">选择仓库</option>
              {gitRepos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {repo.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!gitStatus || busy}
              onClick={() => gitRepoId && void loadGit(gitRepoId)}
              className="rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300 disabled:opacity-40"
            >
              刷新
            </button>
          </span>
        ) : (
          <span className="ml-auto flex items-center gap-2">
            <select
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              className="max-w-[180px] rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-[11px] text-slate-300"
              title="本轮文件所属项目"
            >
              <option value="">全部项目</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <select
              value={selectedId ?? ''}
              onChange={(event) => setSelectedId(event.target.value)}
              className="max-w-[280px] rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-[11px] text-slate-300"
            >
              {scopedSets.length === 0 && <option value="">暂无改动集合</option>}
              {scopedSets.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.sessionId === activeSession?.id ? '本轮 · ' : ''}
                  {set.sessionTitle} · {set.filesCount} 文件
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!detail || busy}
              onClick={() => detail && void run(() => window.awp.changes.refresh({ changeSetId: detail.set.id }))}
              className="rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300 disabled:opacity-40"
            >
              重新计算
            </button>
          </span>
        )}
      </div>

      {error && (
        <div className="shrink-0 border-b border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-4 py-2 text-[11.5px] text-rose-200">
          {error}
        </div>
      )}

      {tab === 'git' ? (
        <div className="flex min-h-0 flex-1">
          <div className="w-[420px] shrink-0 overflow-y-auto border-r border-[var(--border-default)]">
            <div className="flex items-center gap-2 px-3 pt-3">
              <span className="text-[10.5px] uppercase tracking-wide text-slate-600">更改</span>
              <span className="rounded bg-[var(--bg-button)] px-1.5 py-0.5 text-[9.5px] text-slate-400">
                {gitStatus?.files.length ?? 0}
              </span>
            </div>
            <div className="p-2">
              <div className="mb-2 flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1.5">
                <input
                  value={gitMessage}
                  onChange={(event) => setGitMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void commit()
                  }}
                  placeholder={
                    gitStatus
                      ? `Message (Ctrl+Enter to commit on "${gitStatus.branch}")`
                      : 'Message (Ctrl+Enter to commit)'
                  }
                  className="min-w-0 flex-1 bg-transparent text-[11.5px] text-slate-200 outline-none placeholder:text-slate-600"
                />
                <button
                  type="button"
                  disabled={!gitMessage.trim() || !gitStatus?.files.length || busy}
                  onClick={() => void commit()}
                  className="shrink-0 rounded bg-[var(--bg-primary)] px-2 py-0.5 text-[10.5px] text-white hover:bg-[var(--bg-primary-hover)] disabled:opacity-40"
                >
                  提交
                </button>
              </div>
              {gitStatus && gitStatus.files.length === 0 && (
                <div className="px-2 py-8 text-center text-[11.5px] text-slate-600">
                  工作区没有未提交改动
                </div>
              )}
              {!gitStatus && (
                <div className="px-2 py-8 text-center text-[11.5px] text-slate-600">
                  选择一个 Git 工作区
                </div>
              )}
              <FileTree
                files={gitFiles}
                onPick={(path) => {
                  setGitPath(path)
                  setGitDiff(null)
                }}
              />
            </div>
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto p-3">
            {!gitPath || !gitDiff ? (
              <div className="grid h-full place-items-center text-[12px] text-slate-600">
                选择文件查看 diff
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] text-slate-200">{gitPath}</span>
                  <span className="text-[10.5px] text-emerald-400">+{gitDiff.additions}</span>
                  <span className="text-[10.5px] text-rose-400">-{gitDiff.deletions}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void revertGitFile()}
                    className="ml-auto rounded bg-[var(--bg-danger)] px-2 py-1 text-[11px] text-rose-300 hover:bg-[var(--bg-danger-hover)] disabled:opacity-40"
                  >
                    撤销此文件
                  </button>
                </div>
                <div className="overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)]">
                  {gitDiff.patch ? (
                    <PatchLines patch={gitDiff.patch} />
                  ) : (
                    <div className="px-3 py-6 text-center text-[11.5px] text-slate-600">
                      {gitDiff.binary ? '二进制文件，无文本 diff' : '没有可展示的 diff'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="w-[420px] shrink-0 overflow-y-auto border-r border-[var(--border-default)] p-2">
            {detail?.set.source === 'snapshot' && (
              <div className="mb-2 rounded border border-[var(--border-info)] bg-[var(--bg-info-soft)] px-2 py-1.5 text-[10.5px] text-sky-300">
                非 Git 工作区：基于启动时的内容快照，可逐 hunk 审阅与回滚
              </div>
            )}
            {detail?.set.source === 'archive' && (
              <div className="mb-2 rounded border border-[var(--border-warning)] bg-[var(--bg-warning-soft)] px-2 py-1.5 text-[10.5px] text-amber-300">
                归档会话的改动：历史快照，只记录动过哪些文件，不可回滚
              </div>
            )}
            {detail?.set.source === 'workbuddy' && (
              <div className="mb-2 rounded border border-[var(--border-warning)] bg-[var(--bg-warning-soft)] px-2 py-1.5 text-[10.5px] text-amber-300">
                WorkBuddy 历史改动：只读快照，不可回滚
              </div>
            )}
            {detail && (
              <div className="mb-2 flex flex-wrap items-center gap-1 px-1">
                {(
                  [
                    ['all', '全部'],
                    ['added', '写入'],
                    ['modified', '编辑'],
                    ['deleted', '删除'],
                    ['renamed', '重命名']
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFilter(id)}
                    className={cn(
                      'rounded px-2 py-0.5 text-[10.5px] transition-colors',
                      filter === id
                        ? 'bg-[var(--bg-button)] text-slate-100'
                        : 'text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300'
                    )}
                  >
                    {label}
                    <span className="ml-1 text-slate-600">{counts[id]}</span>
                  </button>
                ))}
              </div>
            )}
            {!detail && (
              <div className="px-2 py-8 text-center text-[11.5px] leading-relaxed text-slate-600">
                {activeSession
                  ? `当前会话「${activeSession.title}」还没有产生文件改动`
                  : '选择上方项目 / 会话查看改动记录'}
              </div>
            )}
            {detail && files.length === 0 && counts.all > 0 && (
              <div className="px-2 py-8 text-center text-[11.5px] text-slate-600">
                当前筛选下没有文件
              </div>
            )}
            {detail && counts.all === 0 && (
              <div className="px-2 py-8 text-center text-[11.5px] text-slate-600">
                本会话没有产生文件改动
              </div>
            )}
            <FileTree
              files={turnFiles}
              onPick={(path) => {
                const file = files.find((item) => item.path === path)
                if (file) setSelectedFileId(file.id)
              }}
            />
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto p-3">
            {!selectedFile ? (
              <div className="grid h-full place-items-center text-[12px] text-slate-600">
                选择文件查看 patch
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] text-slate-200">{selectedFile.path}</span>
                  <span
                    className={cn('rounded px-1.5 py-0.5 text-[10px]', FILE_TAG_CLASS[selectedFile.status])}
                  >
                    {FILE_STATUS_LABEL[selectedFile.status]}
                  </span>
                  <span className="text-[10.5px] text-emerald-400">
                    +{selectedFile.additions}
                  </span>
                  <span className="text-[10.5px] text-rose-400">-{selectedFile.deletions}</span>
                  <div className="ml-auto flex items-center gap-1">
                    {detail?.set.sessionId && (
                      <button
                        type="button"
                        onClick={() => openSession(detail.set.sessionId!)}
                        className="rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300"
                      >
                        打开会话
                      </button>
                    )}
                    {detail?.set.archiveSessionId && (
                      <button
                        type="button"
                        onClick={() => openHistory(detail.set.archiveSessionId!)}
                        className="rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300"
                      >
                        打开归档记录
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || !revertible}
                      onClick={() =>
                        void run(() =>
                          runConfirmed(() => window.awp.changes.acceptFile(selectedFile.id))
                        )
                      }
                      className="rounded bg-[var(--bg-success)] px-2 py-1 text-[11px] text-emerald-300 hover:bg-[var(--bg-success-hover)] disabled:opacity-40"
                    >
                      接受文件
                    </button>
                    <button
                      type="button"
                      disabled={busy || !revertible}
                      onClick={() =>
                        void run(() =>
                          runConfirmed(() => window.awp.changes.revertFile(selectedFile.id))
                        )
                      }
                      className="rounded bg-[var(--bg-danger)] px-2 py-1 text-[11px] text-rose-300 hover:bg-[var(--bg-danger-hover)] disabled:opacity-40"
                    >
                      回滚文件
                    </button>
                  </div>
                </div>
                <div className="overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)]">
                  {selectedFile.patch ? (
                    <PatchLines
                      patch={selectedFile.patch}
                      file={selectedFile}
                      onHunk={(index, action) =>
                        void run(() =>
                          action === 'accept'
                            ? runConfirmed(() =>
                                window.awp.changes.acceptHunk(selectedFile.id, index)
                              )
                            : runConfirmed(() =>
                                window.awp.changes.revertHunk(selectedFile.id, index)
                              )
                        )
                      }
                    />
                  ) : (
                    <div className="px-3 py-6 text-center text-[11.5px] text-slate-600">
                      {selectedFile.status === 'added' && selectedFile.hunks.length === 0
                        ? '空文件 / 二进制文件，无文本 patch'
                        : '该文件没有可展示的文本 patch'}
                    </div>
                  )}
                </div>
                <div className="text-[10.5px] text-slate-600">
                  基线：{detail?.set.baseRef ?? '文件快照'} · 会话：
                  {detail?.set.sessionId ?? detail?.set.archiveSessionId ?? '—'} · Agent：
                  {findAgent(agents, detail?.set.agentId ?? '')?.name ?? detail?.set.agentId}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
