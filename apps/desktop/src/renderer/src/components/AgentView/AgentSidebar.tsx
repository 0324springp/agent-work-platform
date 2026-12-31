import { useEffect, useMemo, useRef, useState } from 'react'
import type { NativeAgentThreadMeta, WorkspaceRecord } from '@awp/core'
import { cn } from '@awp/ui'

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function getBaseName(p: string): string {
  if (!p) return '默认对话'
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

interface ProjectGroup {
  key: string
  cwd: string
  name: string
  isDefault: boolean
  workspaceId: string | null
  threads: NativeAgentThreadMeta[]
  latestUpdatedAt: number
}

const COLLAPSED_KEY = 'awp.agent.collapsedProjects'

function readCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY)
    if (!raw) return new Set()
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

function writeCollapsed(set: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]))
  } catch {
    // 忽略存储异常
  }
}

export function AgentSidebar({
  threads,
  workspaces,
  activeThreadId,
  modelCount,
  onNewChat,
  onNewChatInProject,
  onOpenThread,
  onDeleteThread,
  onOpenFolder,
  onOpenSettings
}: {
  threads: NativeAgentThreadMeta[]
  workspaces: WorkspaceRecord[]
  activeThreadId: string | null
  modelCount: number
  onNewChat: () => void
  onNewChatInProject: (cwd: string, name: string, workspaceId: string | null) => void
  onOpenThread: (threadId: string) => void
  onDeleteThread: (threadId: string) => void
  onOpenFolder: (dirPath: string) => void
  onOpenSettings: () => void
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed())
  const [menuGroupKey, setMenuGroupKey] = useState<string | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!menuGroupKey) return undefined
    const onDown = (e: MouseEvent): void => {
      if (sidebarRef.current && !sidebarRef.current.contains(e.target as Node)) {
        setMenuGroupKey(null)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuGroupKey(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuGroupKey])

  const groups = useMemo<ProjectGroup[]>(() => {
    const map = new Map<string, ProjectGroup>()
    for (const t of threads) {
      const normalized = t.cwd.replace(/[\\/]+$/, '').toLowerCase()
      const isDefault = normalized.endsWith('native-agent') && !t.workspaceId
      const key = isDefault ? '__default__' : normalized
      const matchedWs = workspaces.find(
        (w) => w.id === t.workspaceId || w.path.replace(/[\\/]+$/, '').toLowerCase() === normalized
      )
      let group = map.get(key)
      if (!group) {
        group = {
          key,
          cwd: t.cwd,
          name: isDefault ? '默认对话' : matchedWs?.name || getBaseName(t.cwd),
          isDefault,
          workspaceId: matchedWs?.id ?? t.workspaceId ?? null,
          threads: [],
          latestUpdatedAt: t.updatedAt
        }
        map.set(key, group)
      }
      group.threads.push(t)
      if (t.updatedAt > group.latestUpdatedAt) {
        group.latestUpdatedAt = t.updatedAt
      }
    }

    const list = [...map.values()]
    for (const g of list) {
      g.threads.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    list.sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt)
    return list
  }, [threads, workspaces])

  const toggleGroup = (key: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      writeCollapsed(next)
      return next
    })
  }

  return (
    <aside
      ref={sidebarRef}
      className="flex w-[268px] shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)]"
    >
      <div className="p-3">
        <button
          type="button"
          onClick={onNewChat}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-[12.5px] font-medium text-slate-100 transition-colors hover:border-[var(--border-accent)] hover:bg-[var(--bg-hover)]"
        >
          <span>＋</span>
          <span>新建对话</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-3">
        {groups.length === 0 ? (
          <div className="px-3 py-8 text-center text-[11.5px] text-slate-500">
            暂无历史对话
          </div>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.key)
            const menuOpen = menuGroupKey === group.key
            return (
              <div key={group.key} className="space-y-0.5">
                {/* 项目分组头：点击折叠/展开 + 右侧操作菜单 */}
                <div className="group/header relative flex items-center justify-between gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-slate-300 hover:bg-[var(--bg-hover)]">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    title={group.cwd}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <span className="inline-block w-3 shrink-0 text-[9px] text-slate-500">
                      {isCollapsed ? '▸' : '▾'}
                    </span>
                    <span className="truncate font-medium text-slate-300">{group.name}</span>
                    <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 text-[9.5px] text-slate-500">
                      {group.threads.length}
                    </span>
                  </button>

                  <div className="relative flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title="在此项目中新建对话"
                      onClick={(e) => {
                        e.stopPropagation()
                        onNewChatInProject(
                          group.isDefault ? '' : group.cwd,
                          group.isDefault ? '' : group.name,
                          group.workspaceId
                        )
                      }}
                      className="rounded px-1 py-0.5 text-[12px] text-slate-500 opacity-0 transition-opacity hover:bg-[var(--bg-card)] hover:text-slate-100 group-hover/header:opacity-100"
                    >
                      ＋
                    </button>
                    <button
                      type="button"
                      title="项目选项"
                      onClick={(e) => {
                        e.stopPropagation()
                        setMenuGroupKey((k) => (k === group.key ? null : group.key))
                      }}
                      className={cn(
                        'rounded px-1 py-0.5 text-[12px] text-slate-500 transition-opacity hover:bg-[var(--bg-card)] hover:text-slate-100',
                        menuOpen ? 'opacity-100 text-slate-100' : 'opacity-0 group-hover/header:opacity-100'
                      )}
                    >
                      ⋯
                    </button>

                    {menuOpen && (
                      <div className="absolute right-0 top-full z-40 mt-1 w-40 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1 shadow-2xl">
                        <button
                          type="button"
                          onClick={() => {
                            setMenuGroupKey(null)
                            onNewChatInProject(
                              group.isDefault ? '' : group.cwd,
                              group.isDefault ? '' : group.name,
                              group.workspaceId
                            )
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
                        >
                          <span>＋</span>
                          <span>新增对话</span>
                        </button>
                        {!group.isDefault && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setMenuGroupKey(null)
                                onOpenFolder(group.cwd)
                              }}
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
                            >
                              <span>打开项目文件</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMenuGroupKey(null)
                                void navigator.clipboard.writeText(group.cwd)
                              }}
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-slate-300 hover:bg-[var(--bg-hover)]"
                            >
                              <span>复制项目路径</span>
                            </button>
                          </>
                        )}
                        <div className="my-1 border-t border-[var(--border-default)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setMenuGroupKey(null)
                            toggleGroup(group.key)
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200"
                        >
                          <span>{isCollapsed ? '展开该分组' : '折叠该分组'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* 该项目下的对话列表 */}
                {!isCollapsed && (
                  <div className="space-y-0.5 pl-3">
                    {group.threads.map((t) => {
                      const active = t.id === activeThreadId
                      const totalTokens = t.totalInputTokens + t.totalOutputTokens
                      return (
                        <div
                          key={t.id}
                          className={cn(
                            'group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors',
                            active
                              ? 'bg-[var(--bg-selected)] text-slate-100 ring-1 ring-inset ring-[var(--border-accent)]'
                              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenThread(t.id)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate font-medium">{t.title}</div>
                            <div className="mt-0.5 truncate text-[10px] text-slate-500">
                              {t.modelId}
                              {totalTokens > 0 ? ` · ${formatTokens(totalTokens)} tok` : ''}
                            </div>
                          </button>
                          <button
                            type="button"
                            title="删除对话"
                            onClick={() => onDeleteThread(t.id)}
                            className="shrink-0 rounded px-1 py-0.5 text-[11px] text-slate-500 opacity-0 hover:bg-[var(--bg-danger-soft)] hover:text-rose-300 group-hover:opacity-100"
                          >
                            ✕
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      <div className="border-t border-[var(--border-default)] p-2.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-[12px] text-slate-300 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-100"
        >
          <span>Agent设置</span>
          <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-slate-400">
            {modelCount} 模型
          </span>
        </button>
      </div>
    </aside>
  )
}
