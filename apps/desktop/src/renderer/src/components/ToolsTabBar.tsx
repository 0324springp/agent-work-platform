import type { SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, useApp } from '../store'
import { StatusDot } from './StatusDot'

export function ToolsTabBar() {
  const {
    openToolIds,
    activeToolId,
    toolView,
    sessions,
    agents,
    setToolView,
    setActiveTool,
    closeToolTab
  } = useApp()

  const tabs = openToolIds
    .map((id) => sessions.find((s) => s.id === id))
    .filter((s): s is SessionRecord => Boolean(s))

  return (
    <div className="flex h-10 shrink-0 items-stretch gap-px overflow-x-auto border-b border-[var(--border-default)] bg-[var(--bg-sidebar)]">
      <button
        type="button"
        onClick={() => setToolView('overview')}
        className={cn(
          'flex shrink-0 items-center gap-1.5 border-r border-[var(--border-subtle)] px-3.5 text-[12px] transition-colors',
          toolView === 'overview'
            ? 'bg-[var(--bg-app)] text-slate-100'
            : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
        )}
      >
        <span>⊞ 总览</span>
      </button>

      {tabs.map((session) => {
        const agent = findAgent(agents, session.agentId)
        const active = toolView === 'window' && session.id === activeToolId
        return (
          <div
            key={session.id}
            onClick={() => setActiveTool(session.id)}
            className={cn(
              'group flex cursor-pointer items-center gap-2 border-r border-[var(--border-subtle)] px-3 text-[12px] transition-colors',
              active
                ? 'bg-[var(--bg-app)] text-slate-100'
                : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
            )}
          >
            <StatusDot status={session.status} />
            <span className="max-w-[160px] truncate">{agent?.name ?? session.title}</span>
            <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-slate-400">
              {agent?.msix ? 'GUI·包' : 'GUI'}
            </span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                closeToolTab(session.id)
              }}
              className="ml-1 rounded px-1 text-slate-500 opacity-0 transition-opacity hover:bg-[var(--border-strong)] hover:text-slate-200 group-hover:opacity-100"
            >
              ×
            </button>
          </div>
        )
      })}
      <div className="flex-1" />
    </div>
  )
}
