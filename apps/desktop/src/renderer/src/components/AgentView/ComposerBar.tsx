import { useEffect, useRef, useState } from 'react'
import type {
  AgentExtensionCommand,
  NativeAgentEnvKind,
  NativeAgentModelItem,
  NativeAgentPermissionMode,
  NativeAgentUsageSummary,
  SshHostConfig,
  WorkspaceRecord
} from '@awp/core'
import { cn } from '@awp/ui'

type OpenMenu = 'env' | 'folder' | 'model' | 'permission' | 'context' | null

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

export interface SlashCommandItem {
  id: string
  command: string
  label: string
  description: string
  isExtension?: boolean
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { id: 'new', command: '/new', label: '新建对话', description: '清空当前上下文开始新对话' },
  { id: 'compact', command: '/compact', label: '压缩上下文', description: '调用 pi 内核摘要压缩长对话' },
  { id: 'model', command: '/model', label: '配置模型', description: '打开 API 模型（BYOK）设置' },
  { id: 'folder', command: '/folder', label: '选择工作目录', description: '打开本机文件夹选择器' },
  { id: 'ssh', command: '/ssh', label: 'SSH 主机', description: '管理并选择远程 SSH 主机' },
  { id: 'full', command: '/full', label: '完全放行', description: '全部工具直接执行不弹窗' },
  { id: 'ask', command: '/ask', label: '默认审批', description: '写入/执行工具前弹窗确认' },
  { id: 'clear', command: '/clear', label: '清空输入', description: '清空当前输入框内容' }
]

interface TriggerState {
  kind: 'at' | 'slash'
  query: string
  start: number
  end: number
}

function detectTrigger(text: string, cursor: number): TriggerState | null {
  const before = text.slice(0, cursor)
  const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/)
  if (atMatch) {
    const token = atMatch[1]
    return {
      kind: 'at',
      query: token,
      start: cursor - token.length - 1,
      end: cursor
    }
  }
  const slashMatch = before.match(/(?:^|\s)\/([^\s/]*)$/)
  if (slashMatch) {
    const token = slashMatch[1]
    return {
      kind: 'slash',
      query: token,
      start: cursor - token.length - 1,
      end: cursor
    }
  }
  return null
}

function MonitorIcon() {
  return (
    <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" strokeLinecap="round" />
    </svg>
  )
}

function TerminalIcon() {
  return (
    <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 10 3 2.5L7 15M12 15h5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function FolderIcon() {
  return (
    <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  )
}

function BranchIcon() {
  return (
    <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="8" r="2.5" />
      <path d="M6 8.5v7M18 10.5c0 4-6 3-12 5" strokeLinecap="round" />
    </svg>
  )
}

function ShieldIcon() {
  return (
    <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3 5 6v6c0 4.5 3 8 7 9 4-1 7-4.5 7-9V6l-7-3z" strokeLinejoin="round" />
    </svg>
  )
}

function SparkleIcon() {
  return (
    <svg className="size-3.5 shrink-0 text-sky-400" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z" />
    </svg>
  )
}

export function ComposerBar({
  input,
  onInputChange,
  onSend,
  onAbort,
  isRunning,
  envKind,
  onEnvChange,
  sshHosts,
  selectedSshHostId,
  onOpenSshManager,
  workspaces,
  folderPath,
  folderName,
  lockedFolder,
  onSelectWorkspace,
  onPickFolder,
  gitBranch,
  models,
  selectedModelKey,
  onSelectModelKey,
  onOpenApiSettings,
  permissionMode,
  onPermissionModeChange,
  extensionCommands,
  extensionStatuses,
  usageSummary,
  canCompact,
  onCompact,
  onSlashCommand
}: {
  input: string
  onInputChange: (v: string) => void
  onSend: () => void
  onAbort: () => void
  isRunning: boolean
  envKind: NativeAgentEnvKind
  onEnvChange: (kind: NativeAgentEnvKind, sshHostId?: string | null) => void
  sshHosts: SshHostConfig[]
  selectedSshHostId: string | null
  onOpenSshManager: () => void
  workspaces: WorkspaceRecord[]
  folderPath: string
  folderName: string
  lockedFolder: boolean
  onSelectWorkspace: (ws: WorkspaceRecord | null) => void
  onPickFolder: () => Promise<void>
  gitBranch: string | null
  models: NativeAgentModelItem[]
  selectedModelKey: string
  onSelectModelKey: (key: string) => void
  onOpenApiSettings: () => void
  permissionMode: NativeAgentPermissionMode
  onPermissionModeChange: (mode: NativeAgentPermissionMode) => void
  extensionCommands: AgentExtensionCommand[]
  extensionStatuses: Array<{ key: string; text: string }>
  usageSummary: NativeAgentUsageSummary
  canCompact: boolean
  onCompact: () => void
  onSlashCommand: (commandId: string) => void
}) {
  const [menu, setMenu] = useState<OpenMenu>(null)
  const [trigger, setTrigger] = useState<TriggerState | null>(null)
  const [fileItems, setFileItems] = useState<Array<{ path: string; isDir: boolean }>>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const allSlashCommands: SlashCommandItem[] = (() => {
    const builtinIds = new Set(SLASH_COMMANDS.map((c) => c.id))
    const extItems: SlashCommandItem[] = extensionCommands
      .filter((c) => !builtinIds.has(c.name))
      .map((c) => ({
        id: c.name,
        command: `/${c.name}`,
        label: '扩展',
        description: c.description,
        isExtension: true
      }))
    return [...SLASH_COMMANDS, ...extItems]
  })()

  const filteredSlash = trigger?.kind === 'slash'
    ? allSlashCommands
        .filter((c) => {
          const q = trigger.query.toLowerCase()
          return (
            !q ||
            c.id.toLowerCase().includes(q) ||
            c.command.toLowerCase().includes(q) ||
            c.label.toLowerCase().includes(q) ||
            c.description.toLowerCase().includes(q)
          )
        })
        .sort((a, b) => {
          const q = trigger.query.toLowerCase()
          if (!q) return 0
          const score = (item: SlashCommandItem): number => {
            const id = item.id.toLowerCase()
            if (id === q) return 0
            if (id.startsWith(q)) return 1
            if (id.includes(q)) return 2
            return 3
          }
          const diff = score(a) - score(b)
          return diff !== 0 ? diff : a.id.localeCompare(b.id)
        })
    : []

  useEffect(() => {
    if (trigger?.kind !== 'at' || !folderPath) {
      setFileItems([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.awp.nativeAgent
        .listFiles(folderPath, trigger.query)
        .then((items) => {
          if (!cancelled) {
            setFileItems(items)
            setActiveIndex(0)
          }
        })
        .catch(() => {
          if (!cancelled) setFileItems([])
        })
    }, 60)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trigger?.kind, trigger?.query, folderPath])

  const applyFileSuggestion = (relPath: string): void => {
    if (!trigger) return
    const next = `${input.slice(0, trigger.start)}@${relPath} ${input.slice(trigger.end)}`
    onInputChange(next)
    setTrigger(null)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      const pos = trigger.start + relPath.length + 2
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  const applySlashSuggestion = (cmd: SlashCommandItem): void => {
    if (cmd.isExtension && trigger) {
      const next = `${input.slice(0, trigger.start)}${cmd.command} ${input.slice(trigger.end)}`
      onInputChange(next)
      setTrigger(null)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        const pos = trigger.start + cmd.command.length + 1
        el.focus()
        el.setSelectionRange(pos, pos)
      })
      return
    }
    if (trigger) {
      const next = `${input.slice(0, trigger.start)}${input.slice(trigger.end)}`.trim()
      onInputChange(next)
    }
    setTrigger(null)
    onSlashCommand(cmd.id)
  }

  const handleTextareaChange = (val: string, cursor: number): void => {
    onInputChange(val)
    const next = detectTrigger(val, cursor)
    setTrigger(next)
    setActiveIndex(0)
    if (next) setMenu(null)
  }

  useEffect(() => {
    if (!menu) return undefined
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const activeSsh = sshHosts.find((h) => h.id === selectedSshHostId) ?? null
  const activeModel = models.find((m) => `${m.providerId}::${m.id}` === selectedModelKey) ?? null

  return (
    <div ref={rootRef} className="mx-auto w-full max-w-[820px]">
      <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-lg">
        {/* 顶部工具条：运行环境 · 工作目录 · Git 分支 */}
        <div className="relative flex flex-wrap items-center gap-1 border-b border-[var(--border-default)] px-3 py-1.5 text-[12px]">
          {/* 环境选择：此计算机 / SSH 主机 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu((m) => (m === 'env' ? null : 'env'))}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-300 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-100"
            >
              {envKind === 'ssh' ? <TerminalIcon /> : <MonitorIcon />}
              <span className="max-w-[140px] truncate">
                {envKind === 'ssh' && activeSsh ? activeSsh.name : '此计算机'}
              </span>
              <span className="text-[10px] text-slate-500">▾</span>
            </button>

            {menu === 'env' && (
              <div className="absolute bottom-full left-0 z-40 mb-2 w-64 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    onEnvChange('local', null)
                    setMenu(null)
                  }}
                  className={cn(
                    'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                    envKind === 'local'
                      ? 'bg-[var(--bg-selected)] text-slate-100'
                      : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 text-slate-300"><MonitorIcon /></span>
                    <div>
                      <div className="text-[12.5px] font-medium">此计算机</div>
                      <div className="text-[10.5px] text-slate-500">在本机上运行</div>
                    </div>
                  </div>
                  {envKind === 'local' && <span className="text-sky-400">✓</span>}
                </button>

                <div className="my-1 border-t border-[var(--border-default)]" />

                <div className="px-2.5 py-1 text-[10.5px] text-slate-500">SSH 主机</div>
                {sshHosts.map((h) => {
                  const selected = envKind === 'ssh' && selectedSshHostId === h.id
                  return (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        onEnvChange('ssh', h.id)
                        setMenu(null)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                        selected
                          ? 'bg-[var(--bg-selected)] text-slate-100'
                          : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <TerminalIcon />
                        <div className="min-w-0">
                          <div className="truncate text-[12px]">{h.name}</div>
                          <div className="truncate font-mono text-[10px] text-slate-500">
                            {h.user}@{h.host}:{h.port}
                          </div>
                        </div>
                      </div>
                      {selected && <span className="text-sky-400">✓</span>}
                    </button>
                  )
                })}

                <button
                  type="button"
                  onClick={() => {
                    setMenu(null)
                    onOpenSshManager()
                  }}
                  className="mt-0.5 flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-slate-300 hover:bg-[var(--bg-hover)] hover:text-slate-100"
                >
                  <span className="flex items-center gap-2">
                    <TerminalIcon />
                    <span>{sshHosts.length > 0 ? '管理 SSH 主机…' : '新增 SSH 主机…'}</span>
                  </span>
                  <span className="text-slate-500">›</span>
                </button>
              </div>
            )}
          </div>

          {/* 工作目录选择 */}
          <div className="relative">
            <button
              type="button"
              disabled={lockedFolder}
              onClick={() => setMenu((m) => (m === 'folder' ? null : 'folder'))}
              title={folderPath || '选择工作目录'}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-300 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-100 disabled:opacity-65"
            >
              <FolderIcon />
              <span className="max-w-[180px] truncate">{folderName || '选择文件夹'}</span>
              {!lockedFolder && <span className="text-[10px] text-slate-500">▾</span>}
            </button>

            {menu === 'folder' && !lockedFolder && (
              <div className="absolute bottom-full left-0 z-40 mb-2 w-72 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setMenu(null)
                    void onPickFolder()
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] font-medium text-sky-300 hover:bg-[var(--bg-hover)]"
                >
                  <FolderIcon />
                  <span>选择本机文件夹…</span>
                </button>

                {workspaces.length > 0 && (
                  <>
                    <div className="my-1 border-t border-[var(--border-default)]" />
                    <div className="px-2.5 py-1 text-[10.5px] text-slate-500">已登记工作区</div>
                    <div className="max-h-48 overflow-y-auto">
                      {workspaces.map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => {
                            onSelectWorkspace(ws)
                            setMenu(null)
                          }}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                            folderPath === ws.path
                              ? 'bg-[var(--bg-selected)] text-slate-100'
                              : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[12px]">{ws.name}</div>
                            <div className="truncate font-mono text-[10px] text-slate-500">
                              {ws.path}
                            </div>
                          </div>
                          {folderPath === ws.path && <span className="text-sky-400">✓</span>}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <div className="my-1 border-t border-[var(--border-default)]" />
                <button
                  type="button"
                  onClick={() => {
                    onSelectWorkspace(null)
                    setMenu(null)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200"
                >
                  仅对话（不绑定工作区）
                </button>
              </div>
            )}
          </div>

          {/* Git 分支展示 */}
          {gitBranch && (
            <div
              title={`当前 Git 分支：${gitBranch}`}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400"
            >
              <BranchIcon />
              <span className="max-w-[160px] truncate font-mono text-[11.5px]">{gitBranch}</span>
            </div>
          )}

          {/* 扩展模式状态徽章（如 PLAN 模式） */}
          {extensionStatuses.length > 0 && (
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {extensionStatuses.map((st) => (
                <span
                  key={st.key}
                  title={`扩展状态：${st.key}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
                >
                  <span className="inline-block size-1.5 rounded-full bg-amber-400" />
                  <span>{st.text}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 输入框主体 + @ / 补全弹层 */}
        <div className="relative px-4 pt-3 pb-1">
          {trigger?.kind === 'at' && (
            <div className="absolute bottom-full left-3 right-3 z-50 mb-1 max-h-60 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
              <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] text-slate-500">
                <span>提及工作区文件（↑↓ 选择，Enter/Tab 插入）</span>
                {folderName && <span className="font-mono">{folderName}</span>}
              </div>
              {!folderPath ? (
                <button
                  type="button"
                  onClick={() => {
                    setTrigger(null)
                    void onPickFolder()
                  }}
                  className="w-full rounded-lg px-2.5 py-2 text-left text-[12px] text-sky-300 hover:bg-[var(--bg-hover)]"
                >
                  请先选择一个工作目录后再使用 @ 提及文件…
                </button>
              ) : fileItems.length === 0 ? (
                <div className="px-2.5 py-2 text-[11.5px] text-slate-500">
                  没有匹配「{trigger.query}」的文件
                </div>
              ) : (
                fileItems.map((item, idx) => (
                  <button
                    key={item.path}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      applyFileSuggestion(item.path)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11.5px] transition-colors',
                      idx === activeIndex
                        ? 'bg-[var(--bg-selected)] text-slate-100'
                        : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                    )}
                  >
                    <span className="shrink-0 text-slate-500">{item.isDir ? '▸' : '·'}</span>
                    <span className="truncate">{item.path}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {trigger?.kind === 'slash' && (
            <div className="absolute bottom-full left-3 right-3 z-50 mb-1 max-h-64 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
              <div className="px-2.5 py-1 text-[10.5px] text-slate-500">
                快捷操作（↑↓ 选择，Enter/Tab 执行）
              </div>
              {filteredSlash.length === 0 ? (
                <div className="px-2.5 py-2 text-[11.5px] text-slate-500">
                  没有匹配「/{trigger.query}」的命令
                </div>
              ) : (
                filteredSlash.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      applySlashSuggestion(cmd)
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                      idx === activeIndex
                        ? 'bg-[var(--bg-selected)] text-slate-100'
                        : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                        {cmd.command}
                      </span>
                      <span className="truncate text-[12px] font-medium">{cmd.label}</span>
                    </div>
                    <span className="shrink-0 text-[10.5px] text-slate-500">
                      {cmd.description}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) =>
              handleTextareaChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
            }
            onClick={(e) => {
              const target = e.currentTarget
              setTrigger(detectTrigger(target.value, target.selectionStart ?? target.value.length))
            }}
            onKeyDown={(e) => {
              if (trigger) {
                const listLen =
                  trigger.kind === 'at' ? fileItems.length : filteredSlash.length
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setTrigger(null)
                  return
                }
                if (e.key === 'ArrowDown' && listLen > 0) {
                  e.preventDefault()
                  setActiveIndex((i) => (i + 1) % listLen)
                  return
                }
                if (e.key === 'ArrowUp' && listLen > 0) {
                  e.preventDefault()
                  setActiveIndex((i) => (i - 1 + listLen) % listLen)
                  return
                }
                if ((e.key === 'Enter' || e.key === 'Tab') && listLen > 0) {
                  e.preventDefault()
                  if (trigger.kind === 'at') {
                    applyFileSuggestion(fileItems[activeIndex]?.path ?? fileItems[0].path)
                  } else {
                    applySlashSuggestion(filteredSlash[activeIndex] ?? filteredSlash[0])
                  }
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                onSend()
              }
            }}
            placeholder={
              models.length === 0
                ? '先在下方配置一个 API Key 或本地 Ollama…'
                : '随时提问，@ 可提及，/ 可执行操作'
            }
            className="max-h-44 min-h-[52px] w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-slate-100 placeholder-slate-500 outline-none"
          />
        </div>

        {/* 底部工具条：模型选择 · 权限选择 · 发送/停止 */}
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
          {/* 左：模型选择 */}
          <div className="relative flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenApiSettings}
              title="添加/管理 API 模型"
              className="grid size-7 place-items-center rounded-full text-[16px] text-slate-400 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-100"
            >
              ＋
            </button>

            <button
              type="button"
              onClick={() => setMenu((m) => (m === 'model' ? null : 'model'))}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-slate-200 transition-colors hover:bg-[var(--bg-hover)]"
            >
              <SparkleIcon />
              <span className="max-w-[240px] truncate">
                {activeModel ? activeModel.name : '选择模型…'}
              </span>
              <span className="text-[10px] text-slate-500">▾</span>
            </button>

            {menu === 'model' && (
              <div className="absolute bottom-full left-0 z-40 mb-2 w-72 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
                {models.length === 0 ? (
                  <div className="px-3 py-2 text-[11.5px] text-slate-500">暂无已配置模型</div>
                ) : (
                  <div className="max-h-60 overflow-y-auto">
                    {models.map((m) => {
                      const key = `${m.providerId}::${m.id}`
                      const active = key === selectedModelKey
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            onSelectModelKey(key)
                            setMenu(null)
                          }}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                            active
                              ? 'bg-[var(--bg-selected)] text-slate-100'
                              : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[12px] font-medium">{m.name}</div>
                            <div className="truncate text-[10px] text-slate-500">
                              {m.providerName}
                            </div>
                          </div>
                          {active && <span className="text-sky-400">✓</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
                <div className="my-1 border-t border-[var(--border-default)]" />
                <button
                  type="button"
                  onClick={() => {
                    setMenu(null)
                    onOpenApiSettings()
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-sky-300 hover:bg-[var(--bg-hover)]"
                >
                  <span>配置 API 模型…</span>
                  <span>›</span>
                </button>
              </div>
            )}
          </div>

          {/* 右：上下文进度环 + 权限模式 + 发送 */}
          <div className="flex items-center gap-2">
            {/* 上下文占用圆形进度 */}
            {(() => {
              const totalWindow = activeModel?.contextWindow ?? 128000
              const used = usageSummary.contextUsedTokens
              const ratio = totalWindow > 0 ? Math.min(1, Math.max(0, used / totalWindow)) : 0
              const percent = ratio * 100
              const r = 7
              const circ = 2 * Math.PI * r
              const dashOffset = circ * (1 - ratio)
              const strokeColor =
                percent >= 85
                  ? '#f43f5e'
                  : percent >= 60
                    ? '#f59e0b'
                    : '#94a3b8'
              const totalAll =
                usageSummary.inputTokens +
                usageSummary.outputTokens +
                usageSummary.cacheReadTokens +
                usageSummary.cacheWriteTokens
              return (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMenu((m) => (m === 'context' ? null : 'context'))}
                    title={`上下文占用：${formatTokenCount(used)} / ${formatTokenCount(totalWindow)} (${percent.toFixed(1)}%)`}
                    className={cn(
                      'grid size-7 place-items-center rounded-md transition-colors hover:bg-[var(--bg-hover)]',
                      menu === 'context' && 'bg-[var(--bg-hover)]'
                    )}
                  >
                    <svg className="size-4.5 -rotate-90" viewBox="0 0 20 20">
                      <circle
                        cx="10"
                        cy="10"
                        r={r}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        className="text-slate-700"
                      />
                      <circle
                        cx="10"
                        cy="10"
                        r={r}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeDasharray={circ}
                        strokeDashoffset={dashOffset}
                      />
                    </svg>
                  </button>

                  {menu === 'context' && (
                    <div className="absolute bottom-full right-0 z-40 mb-2 w-64 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-3.5 shadow-2xl">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium text-slate-100">上下文占用</span>
                        <span className="font-mono text-[11px]" style={{ color: strokeColor }}>
                          {percent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-slate-400">
                        <span>已用 {formatTokenCount(used)}</span>
                        <span>总量 {formatTokenCount(totalWindow)}</span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-700/70">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(ratio > 0 ? 2 : 0, percent)}%`,
                            backgroundColor: strokeColor
                          }}
                        />
                      </div>

                      <div className="my-2.5 border-t border-[var(--border-default)]" />

                      <div className="space-y-1.5 text-[11.5px]">
                        <div className="text-[10.5px] font-medium text-slate-500">
                          本会话累计 Token
                        </div>
                        <div className="flex justify-between text-slate-300">
                          <span>输入 (Input)</span>
                          <span className="font-mono">{usageSummary.inputTokens.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between text-slate-300">
                          <span>输出 (Output)</span>
                          <span className="font-mono">{usageSummary.outputTokens.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between text-slate-300">
                          <span>缓存读取 (Cache Read)</span>
                          <span className="font-mono">{usageSummary.cacheReadTokens.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between text-slate-300">
                          <span>缓存写入 (Cache Write)</span>
                          <span className="font-mono">{usageSummary.cacheWriteTokens.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between border-t border-[var(--border-default)] pt-1.5 font-medium text-slate-100">
                          <span>合计</span>
                          <span className="font-mono">{totalAll.toLocaleString()}</span>
                        </div>
                      </div>

                      {canCompact && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenu(null)
                            onCompact()
                          }}
                          className="mt-3 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] py-1.5 text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
                        >
                          压缩上下文 (/compact)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}

            <div className="relative">
              <button
                type="button"
                onClick={() => setMenu((m) => (m === 'permission' ? null : 'permission'))}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] transition-colors',
                  permissionMode === 'full_access'
                    ? 'bg-[var(--bg-danger-soft)] text-rose-200 ring-1 ring-inset ring-[var(--border-danger)]'
                    : 'text-slate-300 hover:bg-[var(--bg-hover)] hover:text-slate-100'
                )}
              >
                <ShieldIcon />
                <span>{permissionMode === 'full_access' ? '完全放行' : '默认审批'}</span>
                <span className="text-[10px] opacity-70">▾</span>
              </button>

              {menu === 'permission' && (
                <div className="absolute bottom-full right-0 z-40 mb-2 w-60 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-1.5 shadow-2xl">
                  <button
                    type="button"
                    onClick={() => {
                      onPermissionModeChange('ask')
                      setMenu(null)
                    }}
                    className={cn(
                      'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                      permissionMode === 'ask'
                        ? 'bg-[var(--bg-selected)] text-slate-100'
                        : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                    )}
                  >
                    <div>
                      <div className="text-[12px] font-medium">默认审批</div>
                      <div className="text-[10.5px] text-slate-500">
                        只读自动放行，写入/执行需确认
                      </div>
                    </div>
                    {permissionMode === 'ask' && <span className="text-sky-400">✓</span>}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onPermissionModeChange('full_access')
                      setMenu(null)
                    }}
                    className={cn(
                      'mt-0.5 flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                      permissionMode === 'full_access'
                        ? 'bg-[var(--bg-danger-soft)] text-rose-100 ring-1 ring-inset ring-[var(--border-danger)]'
                        : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                    )}
                  >
                    <div>
                      <div className="text-[12px] font-medium">完全放行</div>
                      <div className="text-[10.5px] text-rose-300/80">
                        全部工具直接执行，不再弹窗询问
                      </div>
                    </div>
                    {permissionMode === 'full_access' && <span className="text-rose-300">✓</span>}
                  </button>
                </div>
              )}
            </div>

            {isRunning ? (
              <button
                type="button"
                onClick={onAbort}
                title="停止生成"
                className="grid size-8 place-items-center rounded-full bg-rose-500/90 text-[12px] font-bold text-white transition-transform hover:bg-rose-500 active:scale-95"
              >
                ■
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={onSend}
                title="发送 (Enter)"
                className="grid size-8 place-items-center rounded-full bg-slate-100 text-[14px] font-bold text-slate-900 transition-all hover:bg-white active:scale-95 disabled:opacity-35"
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
