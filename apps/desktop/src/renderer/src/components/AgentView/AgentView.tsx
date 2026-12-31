import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentExtensionCommand,
  NativeAgentApprovalDecision,
  NativeAgentEnvKind,
  NativeAgentMessage,
  NativeAgentModelItem,
  NativeAgentPermissionMode,
  NativeAgentThreadMeta,
  NativeAgentToolApprovalRequest,
  NativeAgentToolCallView,
  NativeAgentUsageSummary,
  SshHostConfig,
  WorkspaceRecord
} from '@awp/core'

const EMPTY_USAGE: NativeAgentUsageSummary = {
  contextUsedTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0
}
import { cn } from '@awp/ui'
import { useApp } from '../../store'
import { AgentSettingsModal } from './AgentSettingsModal'
import { AgentSidebar } from './AgentSidebar'
import { ComposerBar } from './ComposerBar'
import { SshHostModal } from './SshHostModal'
import { ToolApprovalModal } from './ToolApprovalModal'

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function folderBaseName(p: string): string {
  if (!p) return ''
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export function AgentView() {
  const { workspaces } = useApp()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [threads, setThreads] = useState<NativeAgentThreadMeta[]>([])
  const [models, setModels] = useState<NativeAgentModelItem[]>([])
  const [sshHosts, setSshHosts] = useState<SshHostConfig[]>([])
  const [extensionCommands, setExtensionCommands] = useState<AgentExtensionCommand[]>([])
  const [extStatuses, setExtStatuses] = useState<Record<string, string>>({})
  const [usageSummary, setUsageSummary] = useState<NativeAgentUsageSummary>(EMPTY_USAGE)
  const [toast, setToast] = useState<{
    level: 'info' | 'warning' | 'error'
    text: string
  } | null>(null)
  const [selectedModelKey, setSelectedModelKey] = useState<string>('')
  const [envKind, setEnvKind] = useState<NativeAgentEnvKind>('local')
  const [selectedSshHostId, setSelectedSshHostId] = useState<string | null>(null)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null)
  const [folderPath, setFolderPath] = useState<string>('')
  const [folderName, setFolderName] = useState<string>('')
  const [gitBranch, setGitBranch] = useState<string | null>(null)
  const [permissionMode, setPermissionMode] = useState<NativeAgentPermissionMode>('ask')
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null)
  const [messages, setMessages] = useState<NativeAgentMessage[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [streamingThinking, setStreamingThinking] = useState('')
  const [runningTools, setRunningTools] = useState<NativeAgentToolCallView[]>([])
  const [isRunning, setIsRunning] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [input, setInput] = useState('')
  const [viewError, setViewError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [sshModalOpen, setSshModalOpen] = useState(false)
  const [loadingThread, setLoadingThread] = useState(false)
  const [approvalQueue, setApprovalQueue] = useState<NativeAgentToolApprovalRequest[]>([])
  const activeThreadRef = useRef<string | null>(null)
  const pendingSlashTextRef = useRef<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  activeThreadRef.current = activeThreadId

  const loadThreads = useCallback(async () => {
    const list = await window.awp.nativeAgent.listThreads()
    setThreads(list)
  }, [])

  const loadModels = useCallback(async () => {
    const list = await window.awp.nativeAgent.listModels()
    setModels(list)
    setSelectedModelKey((prev) => {
      if (prev && list.some((m) => `${m.providerId}::${m.id}` === prev)) return prev
      return list[0] ? `${list[0].providerId}::${list[0].id}` : ''
    })
  }, [])

  const loadSshHosts = useCallback(async () => {
    const list = await window.awp.nativeAgent.listSshHosts()
    setSshHosts(list)
  }, [])

  const loadExtensionCommands = useCallback(async (cwd?: string) => {
    try {
      const list = await window.awp.nativeAgent.listExtensionCommands(cwd || undefined)
      setExtensionCommands(list)
    } catch {
      setExtensionCommands([])
    }
  }, [])

  const refreshGitBranch = useCallback(async (dirPath: string) => {
    if (!dirPath) {
      setGitBranch(null)
      return
    }
    try {
      const branch = await window.awp.nativeAgent.getGitBranch(dirPath)
      setGitBranch(branch)
    } catch {
      setGitBranch(null)
    }
  }, [])

  useEffect(() => {
    void loadThreads()
    void loadModels()
    void loadSshHosts()
    void loadExtensionCommands()
  }, [loadThreads, loadModels, loadSshHosts, loadExtensionCommands])

  useEffect(() => {
    void loadExtensionCommands(folderPath || undefined)
  }, [folderPath, loadExtensionCommands])

  useEffect(() => {
    if (envKind === 'local' && folderPath) {
      void refreshGitBranch(folderPath)
    } else {
      setGitBranch(null)
    }
  }, [envKind, folderPath, refreshGitBranch])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const offEvent = window.awp.onNativeAgentEvent((event) => {
      if (event.threadId !== activeThreadRef.current) return
      switch (event.type) {
        case 'agent_start':
          if (pendingSlashTextRef.current) {
            const slashText = pendingSlashTextRef.current
            pendingSlashTextRef.current = null
            setMessages((prev) => [
              ...prev,
              {
                id: `user-${Date.now()}`,
                role: 'user',
                text: slashText,
                timestamp: Date.now()
              }
            ])
          }
          setIsRunning(true)
          setStreamingText('')
          setStreamingThinking('')
          setRunningTools([])
          setViewError(null)
          break
        case 'text_delta':
          setStreamingText((prev) => prev + event.delta)
          break
        case 'thinking_delta':
          setStreamingThinking((prev) => prev + event.delta)
          break
        case 'tool_start':
          setRunningTools((prev) => [
            ...prev,
            {
              id: event.toolCallId,
              name: event.toolName,
              argsPreview: event.argsPreview,
              status: 'running'
            }
          ])
          break
        case 'tool_end':
          setRunningTools((prev) =>
            prev.map((tc) =>
              tc.id === event.toolCallId
                ? {
                    ...tc,
                    status: event.isError ? 'error' : 'completed',
                    resultPreview: event.resultPreview
                  }
                : tc
            )
          )
          break
        case 'message_end':
          if (event.role === 'assistant') {
            setMessages((prev) => [
              ...prev,
              {
                id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                role: 'assistant',
                text: event.text,
                thinking: event.thinking,
                timestamp: Date.now()
              }
            ])
            setStreamingText('')
            setStreamingThinking('')
          }
          break
        case 'usage_update':
          setUsageSummary((prev) => ({
            inputTokens: prev.inputTokens + event.inputTokens,
            outputTokens: prev.outputTokens + event.outputTokens,
            cacheReadTokens: prev.cacheReadTokens + event.cacheReadTokens,
            cacheWriteTokens: prev.cacheWriteTokens + event.cacheWriteTokens,
            contextUsedTokens:
              event.contextUsedTokens > 0 ? event.contextUsedTokens : prev.contextUsedTokens
          }))
          void loadThreads()
          break
        case 'compaction':
          setCompacting(event.status === 'start')
          break
        case 'status':
          setExtStatuses((prev) => {
            const next = { ...prev }
            if (event.text) next[event.key] = event.text
            else delete next[event.key]
            return next
          })
          break
        case 'notice':
          setToast({ level: event.level, text: event.message })
          break
        case 'error':
          pendingSlashTextRef.current = null
          setViewError(event.message)
          setIsRunning(false)
          break
        case 'settled':
          pendingSlashTextRef.current = null
          setIsRunning(false)
          setCompacting(false)
          void loadThreads()
          break
      }
    })

    const offApproval = window.awp.onNativeAgentApproval((req) => {
      setApprovalQueue((prev) => [...prev, req])
    })

    return () => {
      offEvent()
      offApproval()
    }
  }, [loadThreads])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streamingText, runningTools])

  const openThread = async (threadId: string): Promise<void> => {
    setViewError(null)
    setStreamingText('')
    setStreamingThinking('')
    setRunningTools([])
    setIsRunning(false)
    setExtStatuses({})
    setLoadingThread(true)
    setActiveThreadId(threadId)
    try {
      const detail = await window.awp.nativeAgent.openThread(threadId)
      setActiveThreadId(detail.meta.id)
      setMessages(detail.messages)
      setSelectedModelKey(`${detail.meta.providerId}::${detail.meta.modelId}`)
      setSelectedWorkspaceId(detail.meta.workspaceId)
      setFolderPath(detail.meta.cwd)
      setFolderName(folderBaseName(detail.meta.cwd))
      if (detail.meta.permissionMode) setPermissionMode(detail.meta.permissionMode)
      setUsageSummary(detail.usageSummary ?? EMPTY_USAGE)
    } catch (err) {
      setViewError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingThread(false)
    }
  }

  const handleNewChat = (): void => {
    setActiveThreadId(null)
    setMessages([])
    setStreamingText('')
    setStreamingThinking('')
    setRunningTools([])
    setExtStatuses({})
    setUsageSummary(EMPTY_USAGE)
    setViewError(null)
  }

  const handleNewChatInProject = (
    cwd: string,
    name: string,
    workspaceId: string | null
  ): void => {
    handleNewChat()
    setSelectedWorkspaceId(workspaceId)
    setFolderPath(cwd)
    setFolderName(name)
  }

  const handleOpenFolder = async (dirPath: string): Promise<void> => {
    try {
      await window.awp.nativeAgent.revealFolder(dirPath)
    } catch (err) {
      setViewError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDeleteThread = async (threadId: string): Promise<void> => {
    await window.awp.nativeAgent.deleteThread(threadId)
    if (activeThreadId === threadId) handleNewChat()
    await loadThreads()
  }

  const handleSelectWorkspace = (ws: WorkspaceRecord | null): void => {
    if (!ws) {
      setSelectedWorkspaceId(null)
      setFolderPath('')
      setFolderName('')
      setGitBranch(null)
      return
    }
    setSelectedWorkspaceId(ws.id)
    setFolderPath(ws.path)
    setFolderName(ws.name)
  }

  const handlePickFolder = async (): Promise<void> => {
    const picked = await window.awp.nativeAgent.pickFolder()
    if (!picked) return
    const matched = workspaces.find(
      (w) => w.path.toLowerCase() === picked.path.toLowerCase()
    )
    setSelectedWorkspaceId(matched?.id ?? null)
    setFolderPath(picked.path)
    setFolderName(picked.name)
    setGitBranch(picked.gitBranch)
  }

  const handleSlashCommand = async (commandId: string): Promise<void> => {
    switch (commandId) {
      case 'new':
        handleNewChat()
        break
      case 'compact':
        if (!activeThreadId) {
          setViewError('当前没有打开的对话可压缩')
          return
        }
        try {
          await window.awp.nativeAgent.compact(activeThreadId)
        } catch (err) {
          setViewError(err instanceof Error ? err.message : String(err))
        }
        break
      case 'model':
        setSettingsOpen(true)
        break
      case 'folder':
        await handlePickFolder()
        break
      case 'ssh':
        setSshModalOpen(true)
        break
      case 'full':
        await handlePermissionChange('full_access')
        break
      case 'ask':
        await handlePermissionChange('ask')
        break
      case 'clear':
        setInput('')
        break
    }
  }

  const handlePermissionChange = async (mode: NativeAgentPermissionMode): Promise<void> => {
    setPermissionMode(mode)
    if (activeThreadId) {
      await window.awp.nativeAgent.setPermissionMode(activeThreadId, mode)
    }
  }

  const handleSend = async (): Promise<void> => {
    const text = input.trim()
    if (!text || isRunning) return

    const currentModel = models.find((m) => `${m.providerId}::${m.id}` === selectedModelKey)
    if (!currentModel) {
      setSettingsOpen(true)
      return
    }

    if (envKind === 'ssh') {
      setViewError('SSH 主机配置已保存，远程执行通道将在后续版本接入；请先切回「此计算机」运行对话')
      return
    }

    setInput('')
    setViewError(null)
    if (text.startsWith('/')) {
      // 以 / 开头的扩展命令可能是纯模式切换（如 /plan、/doctor），
      // 先暂存；仅在真正触发 LLM 回合（agent_start）时才写入对话流。
      pendingSlashTextRef.current = text
    } else {
      setMessages((prev) => [
        ...prev,
        {
          id: `user-${Date.now()}`,
          role: 'user',
          text,
          timestamp: Date.now()
        }
      ])
    }

    try {
      let threadId = activeThreadId
      if (!threadId) {
        const title = text.length > 24 ? `${text.slice(0, 24)}…` : text
        const detail = await window.awp.nativeAgent.createThread({
          title,
          workspaceId: selectedWorkspaceId,
          cwd: folderPath || undefined,
          providerMode: 'byok',
          providerId: currentModel.providerId,
          modelId: currentModel.id,
          permissionMode,
          envKind,
          sshHostId: selectedSshHostId
        })
        threadId = detail.meta.id
        setActiveThreadId(threadId)
        setFolderPath(detail.meta.cwd)
        setFolderName(folderBaseName(detail.meta.cwd))
        await loadThreads()
      } else {
        await window.awp.nativeAgent.setPermissionMode(threadId, permissionMode)
      }

      setIsRunning(true)
      await window.awp.nativeAgent.sendPrompt(threadId, text, {
        providerId: currentModel.providerId,
        modelId: currentModel.id
      })
      await loadThreads()
    } catch (err) {
      setIsRunning(false)
      setViewError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleAbort = async (): Promise<void> => {
    if (!activeThreadId) return
    await window.awp.nativeAgent.abort(activeThreadId)
    setIsRunning(false)
  }

  const handleApproval = async (decision: NativeAgentApprovalDecision): Promise<void> => {
    const current = approvalQueue[0]
    if (!current) return
    setApprovalQueue((prev) => prev.slice(1))
    await window.awp.nativeAgent.respondApproval(current.requestId, decision)
  }

  const currentApproval = approvalQueue[0] ?? null
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--bg-app)]">
      {/* 左侧历史栏（按项目归类、可折叠、支持项目操作菜单） */}
      {sidebarOpen && (
        <AgentSidebar
          threads={threads}
          workspaces={workspaces}
          activeThreadId={activeThreadId}
          modelCount={models.length}
          onNewChat={handleNewChat}
          onNewChatInProject={handleNewChatInProject}
          onOpenThread={(id) => void openThread(id)}
          onDeleteThread={(id) => void handleDeleteThread(id)}
          onOpenFolder={(dirPath) => void handleOpenFolder(dirPath)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {/* 右侧主聊天区 */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* 极简顶栏 */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
              className="rounded-md px-2 py-1 text-[12px] text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-100"
            >
              {sidebarOpen ? '◧' : '◨'}
            </button>
            {activeThread && (
              <span className="truncate text-[12.5px] font-medium text-slate-300">
                {activeThread.title}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {Object.entries(extStatuses).map(([key, text]) => (
              <span
                key={key}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
              >
                <span className="inline-block size-1.5 rounded-full bg-amber-400" />
                {text}
              </span>
            ))}
            {compacting && (
              <span className="rounded-full border border-[var(--border-warning)] bg-[var(--bg-warning)] px-2 py-0.5 text-[10.5px] text-amber-200">
                压缩上下文中…
              </span>
            )}
            {activeThread && (
              <span className="text-[11px] text-slate-500">
                {formatTokens(activeThread.totalInputTokens + activeThread.totalOutputTokens)} tok
              </span>
            )}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="rounded-md border border-[var(--border-default)] px-2.5 py-1 text-[11.5px] text-slate-300 hover:bg-[var(--bg-hover)] hover:text-slate-100"
            >
              API 设置
            </button>
          </div>
        </header>

        {/* 消息流 */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-6 py-6">
            {loadingThread && (
              <div className="flex items-center gap-2 py-8 text-[12.5px] text-slate-400">
                <span className="inline-block size-2 animate-pulse rounded-full bg-sky-400" />
                <span>正在加载历史对话…</span>
              </div>
            )}

            {!loadingThread && !activeThreadId && messages.length === 0 && !streamingText && runningTools.length === 0 && (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-[var(--accent)] to-[var(--accent-violet)] text-lg font-bold text-white">
                  A
                </div>
                <h1 className="text-[18px] font-medium text-slate-100">
                  有什么我可以帮你做的？
                </h1>
                <p className="mt-2 max-w-[460px] text-[12.5px] leading-relaxed text-slate-500">
                  基于 pi-coding-agent 内核，支持读写工作区文件与执行命令。
                  你可以在下方输入框选择运行环境、工作目录、模型与权限模式。
                </p>
                {models.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="mt-5 rounded-lg bg-[var(--bg-primary)] px-5 py-2 text-[12.5px] font-medium text-white hover:bg-[var(--bg-primary-hover)]"
                  >
                    先配置一个 API Key / Ollama
                  </button>
                )}
              </div>
            )}

            {!loadingThread && activeThreadId && messages.length === 0 && !streamingText && runningTools.length === 0 && !viewError && (
              <div className="py-16 text-center text-[12.5px] text-slate-500">
                该历史对话暂无消息记录
              </div>
            )}

            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[82%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-[var(--bg-selected)] px-4 py-2.5 text-[13px] leading-relaxed text-slate-100 ring-1 ring-inset ring-[var(--border-accent)]">
                      {msg.text}
                    </div>
                  </div>
                )
              }
              if (msg.role === 'tool') {
                return (
                  <details
                    key={msg.id}
                    className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2 text-[11.5px] text-slate-400"
                  >
                    <summary className="cursor-pointer select-none font-mono text-[11px] text-slate-400">
                      工具返回结果
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                      {msg.text}
                    </pre>
                  </details>
                )
              }
              const isFailure = msg.text.startsWith('[模型请求失败]')
              const isNotice = msg.text.startsWith('[提示]') || msg.text.startsWith('[扩展状态]')
              return (
                <div key={msg.id} className="space-y-2">
                  {msg.thinking && (
                    <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2">
                      <summary className="cursor-pointer select-none text-[11.5px] text-slate-400">
                        思考过程
                      </summary>
                      <div className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-slate-400">
                        {msg.thinking}
                      </div>
                    </details>
                  )}
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="space-y-1.5">
                      {msg.toolCalls.map((tc) => (
                        <details
                          key={tc.id}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-[11.5px]"
                        >
                          <summary className="cursor-pointer select-none font-mono text-slate-300">
                            调用工具：{tc.name}
                          </summary>
                          <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] text-slate-400">
                            {tc.argsPreview}
                          </pre>
                        </details>
                      ))}
                    </div>
                  )}
                  {msg.text && (
                    isFailure ? (
                      <div className="rounded-lg border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-4 py-2.5 text-[12px] leading-relaxed text-rose-200">
                        {msg.text}
                      </div>
                    ) : isNotice ? (
                      <div className="rounded-lg border border-[var(--border-accent)] bg-[var(--bg-accent-soft)] px-4 py-2 text-[12px] leading-relaxed text-sky-200">
                        {msg.text}
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-slate-200">
                        {msg.text}
                      </div>
                    )
                  )}
                </div>
              )
            })}

            {/* 流式工具卡片 */}
            {runningTools.map((tc) => (
              <div
                key={tc.id}
                className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-2.5 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11.5px] text-slate-200">{tc.name}</span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[10px]',
                      tc.status === 'running' && 'bg-[var(--bg-accent-soft)] text-sky-300',
                      tc.status === 'completed' && 'bg-[var(--bg-success)] text-emerald-300',
                      (tc.status === 'error' || tc.status === 'denied') &&
                        'bg-[var(--bg-danger-soft)] text-rose-300'
                    )}
                  >
                    {tc.status === 'running'
                      ? '执行中…'
                      : tc.status === 'completed'
                        ? '完成'
                        : '失败'}
                  </span>
                </div>
                {tc.resultPreview && (
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-inset)] p-2 font-mono text-[10.5px] text-slate-400">
                    {tc.resultPreview}
                  </pre>
                )}
              </div>
            ))}

            {/* 流式输出 / 等待首包指示 */}
            {isRunning && !streamingThinking && !streamingText && runningTools.length === 0 && (
              <div className="flex items-center gap-2 text-[12.5px] text-slate-400">
                <span className="inline-block size-2 animate-pulse rounded-full bg-sky-400" />
                <span>正在等待模型响应…</span>
              </div>
            )}
            {(streamingThinking || streamingText) && (
              <div className="space-y-2">
                {streamingThinking && (
                  <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-[12px] text-slate-400">
                    <div className="mb-1 text-[10.5px] text-slate-500">思考中…</div>
                    <div className="whitespace-pre-wrap leading-relaxed">{streamingThinking}</div>
                  </div>
                )}
                {streamingText && (
                  <div className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-slate-200">
                    {streamingText}
                    <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-sky-400 align-middle" />
                  </div>
                )}
              </div>
            )}

            {viewError && (
              <div className="rounded-lg border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-4 py-2.5 text-[12px] text-rose-200">
                {viewError}
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* 底部一体化输入栏（环境 / 目录 / 分支 / 模型 / 权限） */}
        <div className="relative shrink-0 bg-[var(--bg-app)] px-6 pb-4 pt-2">
          {toast && (
            <div
              role="status"
              className={cn(
                'mx-auto mb-2 flex w-full max-w-[820px] items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-[12px] shadow-md',
                toast.level === 'warning'
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                  : toast.level === 'error'
                    ? 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-200'
                    : 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)] text-sky-200'
              )}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                ✕
              </button>
            </div>
          )}
          <ComposerBar
            input={input}
            onInputChange={setInput}
            onSend={() => void handleSend()}
            onAbort={() => void handleAbort()}
            isRunning={isRunning}
            envKind={envKind}
            onEnvChange={(kind, hostId) => {
              setEnvKind(kind)
              setSelectedSshHostId(hostId ?? null)
            }}
            sshHosts={sshHosts}
            selectedSshHostId={selectedSshHostId}
            onOpenSshManager={() => setSshModalOpen(true)}
            workspaces={workspaces}
            folderPath={folderPath}
            folderName={folderName}
            lockedFolder={Boolean(activeThread)}
            onSelectWorkspace={handleSelectWorkspace}
            onPickFolder={handlePickFolder}
            gitBranch={gitBranch}
            models={models}
            selectedModelKey={selectedModelKey}
            onSelectModelKey={setSelectedModelKey}
            onOpenApiSettings={() => setSettingsOpen(true)}
            permissionMode={permissionMode}
            onPermissionModeChange={(mode) => void handlePermissionChange(mode)}
            extensionCommands={extensionCommands}
            extensionStatuses={Object.entries(extStatuses).map(([key, text]) => ({ key, text }))}
            usageSummary={usageSummary}
            canCompact={Boolean(activeThreadId) && !isRunning}
            onCompact={() => void handleSlashCommand('compact')}
            onSlashCommand={(cmdId) => void handleSlashCommand(cmdId)}
          />
        </div>
      </main>

      {settingsOpen && (
        <AgentSettingsModal
          permissionMode={permissionMode}
          onPermissionModeChange={(mode) => void handlePermissionChange(mode)}
          onClose={() => setSettingsOpen(false)}
          onChanged={async () => {
            await loadModels()
            await loadExtensionCommands(folderPath || undefined)
          }}
        />
      )}

      {sshModalOpen && (
        <SshHostModal
          onClose={() => setSshModalOpen(false)}
          onChanged={loadSshHosts}
          onSelectHost={(h) => {
            setEnvKind('ssh')
            setSelectedSshHostId(h.id)
          }}
        />
      )}

      {currentApproval && (
        <ToolApprovalModal
          request={currentApproval}
          onRespond={(decision) => void handleApproval(decision)}
        />
      )}
    </div>
  )
}
