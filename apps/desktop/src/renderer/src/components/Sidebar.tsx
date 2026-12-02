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
    <div className="mt-1 space-y-0.5 rounded-md border border-[#243044] bg-[#10151f] p-1 shadow-xl">
      {agents.map((agent) => {
        const usable =
          agent.available && (agent.control === 'pty' || agent.control === 'window')
        const reason = !agent.available
          ? '未安装'
          : agent.control === 'window' && !agent.resolvedPath
            ? '缺少程序路径'
            : '即将支持'
        return (
          <button
            key={agent.id}
            type="button"
            disabled={!usable}
            onClick={() => onPick(agent.id)}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[12px]',
              usable
                ? 'text-slate-200 hover:bg-[#1b2434]'
                : 'cursor-not-allowed text-slate-600'
            )}
          >
            <span className="truncate">{agent.name}</span>
            <span className="shrink-0 text-[10px] text-slate-500">
              {usable ? (agent.control === 'window' ? 'GUI' : agent.kind) : reason}
            </span>
          </button>
        )
      })}
      {agents.length === 0 && <div className="px-2 py-2 text-[12px] text-slate-500">无可用 Agent</div>}
    </div>
  )
}

export function Sidebar({
  width,
  onOpenDoctor,
  onOpenSettings
}: {
  width: number
  onOpenDoctor: () => void
  onOpenSettings: () => void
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
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col border-r border-[#1b2230] bg-[#0e1219]"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[#1b2230] px-3">
        <div className="grid size-5 place-items-center rounded bg-gradient-to-br from-[#3b82f6] to-[#8b5cf6] text-[10px] font-bold text-white">
          A
        </div>
        <div className="text-[13px] font-medium text-slate-200">AgentWorkPlatform</div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2">
        {workspaces.length === 0 && (
          <div className="px-2 py-6 text-center text-[12px] leading-relaxed text-slate-500">
            还没有工作区
            <br />
            添加一个代码目录开始
          </div>
        )}

        {workspaces.map((workspace) => {
          const list = sessions.filter((s) => s.workspaceId === workspace.id)
          const isCollapsed = collapsed[workspace.id] === true
          return (
            <div key={workspace.id} className="mb-1">
              <div className="group flex items-center gap-1 rounded-md px-1.5 py-1.5 hover:bg-[#131a26]">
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
                  onClick={() => void revealWorkspace(workspace.id)}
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
                  onClick={() => setPickerFor(pickerFor === workspace.id ? null : workspace.id)}
                  className="shrink-0 rounded px-1 text-[13px] text-slate-500 opacity-0 hover:bg-[#243044] hover:text-slate-200 group-hover:opacity-100"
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
                  className="shrink-0 rounded px-1 text-[11px] text-slate-600 opacity-0 hover:bg-[#3a1d24] hover:text-rose-300 group-hover:opacity-100"
                  title="移除工作区"
                >
                  ×
                </button>
              </div>

              {pickerFor === workspace.id && (
                <div className="px-2 pb-1">
                  <AgentPickList
                    agents={agents}
                    onPick={(agentId) => {
                      setPickerFor(null)
                      void createSession(agentId, workspace.id)
                    }}
                  />
                </div>
              )}

              {!isCollapsed && (
                <div className="ml-2 space-y-px border-l border-[#1a2230] pl-1.5">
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
                            ? 'bg-[#182234] text-slate-100'
                            : 'text-slate-400 hover:bg-[#131a26] hover:text-slate-200'
                        )}
                      >
                        <StatusDot status={session.status} />
                        <span className="min-w-0 flex-1 truncate">{session.title}</span>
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

      <div className="shrink-0 space-y-1 border-t border-[#1b2230] p-2">
        <button
          type="button"
          onClick={() => void addWorkspace()}
          className="w-full rounded-md bg-[#1b2536] px-3 py-1.5 text-[12px] text-slate-200 transition-colors hover:bg-[#243149]"
        >
          + 添加工作区
        </button>
        <button
          type="button"
          onClick={() => setView(view === 'review' ? 'workspace' : 'review')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            view === 'review'
              ? 'bg-[#182234] text-slate-100'
              : 'text-slate-400 hover:bg-[#131a26] hover:text-slate-200'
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
              ? 'bg-[#182234] text-slate-100'
              : 'text-slate-400 hover:bg-[#131a26] hover:text-slate-200'
          )}
        >
          <span>活动面板</span>
          <span className="text-[10px] text-slate-600">
            {sessions.filter((session) => session.status === 'running').length} 运行
          </span>
        </button>
        <button
          type="button"
          onClick={() => setView(view === 'history' ? 'workspace' : 'history')}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[12px] transition-colors',
            view === 'history'
              ? 'bg-[#182234] text-slate-100'
              : 'text-slate-400 hover:bg-[#131a26] hover:text-slate-200'
          )}
        >
          <span>历史归档</span>
          <span className="text-[10px] text-slate-600">搜索</span>
        </button>
        <button
          type="button"
          onClick={onOpenDoctor}
          className="w-full rounded-md px-3 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-[#131a26] hover:text-slate-200"
        >
          Agent 体检
          <span className="ml-1 text-[10px] text-slate-600">
            {agents.filter((a) => a.available).length}/{agents.length}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          className="w-full rounded-md px-3 py-1.5 text-[12px] text-slate-400 transition-colors hover:bg-[#131a26] hover:text-slate-200"
        >
          外观设置
          <span className="ml-1 text-[10px] text-slate-600">字体 / 字号</span>
        </button>
      </div>
    </aside>
  )
}
