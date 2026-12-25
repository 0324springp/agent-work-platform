import { useState } from 'react'
import type { AgentRuntime, SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { useApp } from '../store'

function getToolSession(sessions: SessionRecord[], agentId: string): SessionRecord | undefined {
  const list = sessions.filter((s) => s.mode === 'window' && s.agentId === agentId)
  return list.find((s) => s.status === 'running') ?? list[0]
}

function ToolGroup({
  title,
  items,
  sessions,
  activeToolId,
  toolView,
  expandedId,
  onToggleExpand,
  onOpenPanel,
  onFocus,
  onStop
}: {
  title: string
  items: AgentRuntime[]
  sessions: SessionRecord[]
  activeToolId: string | null
  toolView: string
  expandedId: string | null
  onToggleExpand: (agentId: string) => void
  onOpenPanel: (agentId: string) => void
  onFocus: (sessionId: string) => void
  onStop: (sessionId: string) => void
}) {
  if (items.length === 0) return null
  return (
    <div className="mb-2">
      <div className="flex items-center justify-between px-2 pb-1 pt-2 text-[10.5px] text-slate-500">
        <span>{title}</span>
        <span>{items.length}</span>
      </div>
      <div className="space-y-0.5">
        {items.map((agent) => {
          const session = getToolSession(sessions, agent.id)
          const running = session?.status === 'running'
          const active = toolView === 'window' && session && session.id === activeToolId
          const expanded = expandedId === agent.id
          return (
            <div key={agent.id}>
              <button
                type="button"
                disabled={!agent.available}
                onClick={() => onToggleExpand(agent.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors',
                  active || expanded
                    ? 'bg-[var(--bg-selected)] text-slate-100'
                    : agent.available
                      ? 'text-slate-300 hover:bg-[var(--bg-hover)] hover:text-slate-100'
                      : 'cursor-not-allowed text-slate-600'
                )}
                title={agent.resolvedPath ?? agent.msixTarget?.aumid ?? '未检测到安装路径'}
              >
                <span
                  className={cn(
                    'grid size-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-[var(--accent-violet)] to-[var(--accent)] text-[11px] font-bold text-white',
                    !agent.available && 'opacity-40'
                  )}
                >
                  {agent.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium">{agent.name}</span>
                  <span className="block truncate text-[10px] text-slate-500">
                    {running
                      ? `运行中${session?.pid ? ` · PID ${session.pid}` : ''}`
                      : agent.available
                        ? agent.msix
                          ? 'MSIX · 已安装'
                          : agent.resolvedVersion
                            ? `已安装 · ${agent.resolvedVersion}`
                            : '已安装'
                        : '未安装'}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-block size-1.5 rounded-full',
                      running ? 'bg-emerald-400' : agent.available ? 'bg-slate-500' : 'bg-slate-700'
                    )}
                  />
                  {agent.available && (
                    <span className="text-[10px] text-slate-500">{expanded ? '▾' : '▸'}</span>
                  )}
                </span>
              </button>

              {agent.available && expanded && (
                <div className="mt-0.5 ml-3 space-y-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-inset)] p-1 shadow-lg">
                  <button
                    type="button"
                    onClick={() => onOpenPanel(agent.id)}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-slate-200 transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span>打开控制页</span>
                    <span className="text-[10px] text-slate-500">不启动</span>
                  </button>

                  {running && session && (
                    <>
                      <button
                        type="button"
                        onClick={() => onFocus(session.id)}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-slate-200 transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <span>聚焦外部窗口</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onStop(session.id)}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-rose-300 transition-colors hover:bg-[var(--bg-danger)]"
                      >
                        <span>停止工具</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ToolsSidebar({ width }: { width: number }) {
  const {
    agents,
    sessions,
    activeToolId,
    toolView,
    setToolView,
    openOrLaunchTool,
    focusWindow,
    stopSession
  } = useApp()
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const guiAgents = agents.filter((a) => a.control === 'window')
  const runningAgents = guiAgents.filter((a) =>
    sessions.some((s) => s.mode === 'window' && s.agentId === a.id && s.status === 'running')
  )
  const installedAgents = guiAgents.filter(
    (a) => a.available && !runningAgents.some((r) => r.id === a.id)
  )
  const missingAgents = guiAgents.filter((a) => !a.available)
  const availableCount = guiAgents.filter((a) => a.available).length

  const toggleExpand = (agentId: string) => {
    setExpandedId((prev) => (prev === agentId ? null : agentId))
  }

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)]"
    >
      <div className="flex items-center justify-between px-3 pb-1 pt-2.5 text-[10.5px] uppercase tracking-wider text-slate-500">
        <span>GUI 工具</span>
        <span>
          {availableCount}/{guiAgents.length} 可用
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        <ToolGroup
          title="运行中"
          items={runningAgents}
          sessions={sessions}
          activeToolId={activeToolId}
          toolView={toolView}
          expandedId={expandedId}
          onToggleExpand={toggleExpand}
          onOpenPanel={(id) => {
            setExpandedId(null)
            void openOrLaunchTool(id, false)
          }}
          onFocus={(sessionId) => {
            setExpandedId(null)
            void focusWindow(sessionId)
          }}
          onStop={(sessionId) => {
            setExpandedId(null)
            void stopSession(sessionId)
          }}
        />
        <ToolGroup
          title="已安装"
          items={installedAgents}
          sessions={sessions}
          activeToolId={activeToolId}
          toolView={toolView}
          expandedId={expandedId}
          onToggleExpand={toggleExpand}
          onOpenPanel={(id) => {
            setExpandedId(null)
            void openOrLaunchTool(id, false)
          }}
          onFocus={(sessionId) => {
            setExpandedId(null)
            void focusWindow(sessionId)
          }}
          onStop={(sessionId) => {
            setExpandedId(null)
            void stopSession(sessionId)
          }}
        />
        <ToolGroup
          title="未安装"
          items={missingAgents}
          sessions={sessions}
          activeToolId={activeToolId}
          toolView={toolView}
          expandedId={expandedId}
          onToggleExpand={toggleExpand}
          onOpenPanel={(id) => {
            setExpandedId(null)
            void openOrLaunchTool(id, false)
          }}
          onFocus={(sessionId) => {
            setExpandedId(null)
            void focusWindow(sessionId)
          }}
          onStop={(sessionId) => {
            setExpandedId(null)
            void stopSession(sessionId)
          }}
        />
        {guiAgents.length === 0 && (
          <div className="px-2 py-6 text-center text-[12px] text-slate-500">
            未注册任何 GUI 工具
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-1 border-t border-[var(--border-default)] p-2">
        <button
          type="button"
          onClick={() => setToolView('overview')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            toolView === 'overview'
              ? 'bg-[var(--bg-selected)] text-slate-100'
              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
          )}
        >
          <span>工具总览</span>
          <span className="text-[10px] text-slate-600">卡片视图</span>
        </button>
        <button
          type="button"
          onClick={() => setToolView('history')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            toolView === 'history'
              ? 'bg-[var(--bg-selected)] text-slate-100'
              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
          )}
        >
          <span>历史归档</span>
          <span className="text-[10px] text-slate-600">GUI 会话</span>
        </button>
      </div>
    </aside>
  )
}
