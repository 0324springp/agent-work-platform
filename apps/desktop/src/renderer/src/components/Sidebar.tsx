import { useState } from 'react'
import type { AgentRuntime, SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, useApp } from '../store'
import { StatusDot } from './StatusDot'

function AgentPickList({
  agents,
  onPick
}: {
  agents: AgentRuntime[]
  onPick: (agentId: string) => void
}) {
  return (
    <div className="mt-1 space-y-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-inset)] p-1 shadow-xl">
      {agents.map((agent) => {
        const usable = agent.available && agent.control === 'pty'
        const reason = !agent.available ? '未安装' : '即将支持'
        return (
          <button
            key={agent.id}
            type="button"
            disabled={!usable}
            onClick={() => onPick(agent.id)}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[12px]',
              usable
                ? 'text-slate-200 hover:bg-[var(--bg-hover)]'
                : 'cursor-not-allowed text-slate-600'
            )}
          >
            <span className="truncate">{agent.name}</span>
            <span className="shrink-0 text-[10px] text-slate-500">
              {usable ? agent.kind : reason}
            </span>
          </button>
        )
      })}
      {agents.length === 0 && <div className="px-2 py-2 text-[12px] text-slate-500">无可用 CLI Agent</div>}
    </div>
  )
}

export function Sidebar({
  width
}: {
  width: number
}) {
  const {
    workspaces,
    sessions,
    agents,
    activeId,
    createSession,
    addWorkspace,
    removeWorkspace,
    revealWorkspace,
    openSession,
    view,
    setView
  } = useApp()
  const [pickerFor, setPickerFor] = useState<string | null>(null)
  const [expandedWorkspaceId, setExpandedWorkspaceId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const cliAgents = agents.filter((a) => a.control === 'pty')
  const cliSessions = sessions.filter((s) => s.mode !== 'window')
  const waitingCount = cliSessions.filter((session) => session.status === 'waiting').length

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)]"
    >
      <div className="flex items-center justify-between px-3 pb-1 pt-2.5 text-[10.5px] uppercase tracking-wider text-slate-500">
        <span>代码工作区 · 仅 CLI</span>
        <span>{workspaces.length} 个项目</span>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-1">
        {workspaces.length === 0 && (
          <div className="px-2 py-6 text-center text-[12px] leading-relaxed text-slate-500">
            还没有工作区
            <br />
            添加一个代码目录开始
          </div>
        )}

        {workspaces.map((workspace) => {
          const list = cliSessions.filter((s) => s.workspaceId === workspace.id)
          const isCollapsed = collapsed[workspace.id] === true
          return (
            <div key={workspace.id} className="mb-1">
              <div className="group flex items-center gap-1 rounded-md px-1.5 py-1.5 hover:bg-[var(--bg-hover)]">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((prev) => ({ ...prev, [workspace.id]: !isCollapsed }))
                  }
                  className="w-3 shrink-0 text-[10px] text-slate-500"
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPickerFor(null)
                    setExpandedWorkspaceId((prev) => (prev === workspace.id ? null : workspace.id))
                  }}
                  className="flex min-w-0 flex-1 flex-col items-start"
                  title={workspace.path}
                >
                  <span className="max-w-full truncate text-[12.5px] font-medium text-slate-200">
                    {workspace.name}
                  </span>
                  <span className="max-w-full truncate text-[10.5px] text-slate-600">
                    {workspace.path}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExpandedWorkspaceId(null)
                    setPickerFor(pickerFor === workspace.id ? null : workspace.id)
                  }}
                  className="shrink-0 rounded px-1 text-[13px] text-slate-500 opacity-0 hover:bg-[var(--border-strong)] hover:text-slate-200 group-hover:opacity-100"
                  title="新建会话"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`移除工作区「${workspace.name}」及其会话记录？`)) {
                      void removeWorkspace(workspace.id)
                    }
                  }}
                  className="shrink-0 rounded px-1 text-[11px] text-slate-600 opacity-0 hover:bg-[var(--bg-danger)] hover:text-rose-300 group-hover:opacity-100"
                  title="移除工作区"
                >
                  ×
                </button>
              </div>

              {expandedWorkspaceId === workspace.id && (
                <div className="mx-2 mb-1 space-y-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-inset)] p-1 shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedWorkspaceId(null)
                      setPickerFor(workspace.id)
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-slate-200 transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span>新建 CLI 会话</span>
                    <span className="text-[10px] text-slate-500">选择 Agent</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedWorkspaceId(null)
                      void revealWorkspace(workspace.id)
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-slate-200 transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span>打开项目文件夹</span>
                    <span className="text-[10px] text-slate-500">资源管理器</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedWorkspaceId(null)
                      if (window.confirm(`移除工作区「${workspace.name}」及其会话记录？`)) {
                        void removeWorkspace(workspace.id)
                      }
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11.5px] text-rose-300 transition-colors hover:bg-[var(--bg-danger)]"
                  >
                    <span>移除工作区</span>
                  </button>
                </div>
              )}

              {pickerFor === workspace.id && (
                <div className="px-2 pb-1">
                  <AgentPickList
                    agents={cliAgents}
                    onPick={(agentId) => {
                      setPickerFor(null)
                      void createSession(agentId, workspace.id)
                    }}
                  />
                </div>
              )}

              {!isCollapsed && (
                <div className="ml-2 space-y-px border-l border-[var(--border-subtle)] pl-1.5">
                  {list.length === 0 && (
                    <div className="px-2 py-1 text-[11.5px] text-slate-600">暂无会话</div>
                  )}
                  {list.map((session: SessionRecord) => {
                    const agent = findAgent(agents, session.agentId)
                    const active = session.id === activeId
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => openSession(session.id)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px]',
                          active
                            ? 'bg-[var(--bg-selected)] text-slate-100'
                            : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
                        )}
                      >
                        <StatusDot status={session.status} />
                        <span className="min-w-0 flex-1 truncate">{session.title}</span>
                        {session.status === 'waiting' && (
                          <span
                            title={session.waitingReason ?? '等待你的确认'}
                            className="shrink-0 rounded bg-[var(--bg-warning)] px-1 py-0.5 text-[9.5px] text-amber-200"
                          >
                            {session.waitingReason ?? '等待确认'}
                          </span>
                        )}
                        <span className="shrink-0 text-[10px] text-slate-600">
                          {agent?.name ?? session.agentId}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="shrink-0 space-y-1 border-t border-[var(--border-default)] p-2">
        <button
          type="button"
          onClick={() => void addWorkspace()}
          className="w-full rounded-md bg-[var(--bg-button)] px-3 py-1.5 text-[12px] text-slate-200 transition-colors hover:bg-[var(--bg-button-hover)]"
        >
          + 添加工作区
        </button>
        <button
          type="button"
          onClick={() => setView(view === 'review' ? 'workspace' : 'review')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            view === 'review'
              ? 'bg-[var(--bg-selected)] text-slate-100'
              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
          )}
        >
          <span>Diff 审阅</span>
          <span className="text-[10px] text-slate-600">ChangeSet</span>
        </button>
        <button
          type="button"
          onClick={() => setView(view === 'activity' ? 'workspace' : 'activity')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            view === 'activity'
              ? 'bg-[var(--bg-selected)] text-slate-100'
              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
          )}
        >
          <span>活动面板</span>
          <span className="text-[10px] text-slate-600">
            {cliSessions.filter((session) => session.status === 'running').length} 运行
            {waitingCount > 0 && (
              <span className="ml-1 text-amber-300">· {waitingCount} 等待</span>
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setView(view === 'history' ? 'workspace' : 'history')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            view === 'history'
              ? 'bg-[var(--bg-selected)] text-slate-100'
              : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
          )}
        >
          <span>历史归档</span>
          <span className="text-[10px] text-slate-600">搜索</span>
        </button>
      </div>
    </aside>
  )
}
