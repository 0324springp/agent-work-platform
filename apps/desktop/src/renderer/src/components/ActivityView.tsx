import { useEffect, useMemo, useState } from 'react'
import type { ActivityEvent, ActivityKind, SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, useApp } from '../store'
import { STATUS_LABEL, StatusDot } from './StatusDot'

const KIND_META: Record<ActivityKind, { label: string; className: string }> = {
  session: { label: '会话', className: 'bg-[var(--bg-info-soft)] text-sky-300' },
  process: { label: '进程', className: 'bg-[var(--bg-success)] text-emerald-300' },
  window: { label: '窗口', className: 'bg-[var(--bg-violet-soft)] text-violet-300' },
  file: { label: '文件', className: 'bg-[var(--bg-warning)] text-amber-300' },
  error: { label: '异常', className: 'bg-[var(--bg-danger)] text-rose-300' }
}

const FILTERS: Array<{ id: '' | ActivityKind; label: string }> = [
  { id: '', label: '全部' },
  { id: 'file', label: '文件' },
  { id: 'process', label: '进程' },
  { id: 'window', label: '窗口' },
  { id: 'session', label: '会话' }
]

function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString()
}

function duration(session: SessionRecord): string {
  const start = session.startedAt
  if (!start) return '—'
  const seconds = Math.max(0, Math.floor(((session.endedAt ?? Date.now()) - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function LiveCard({ session }: { session: SessionRecord }) {
  const { agents, openSession } = useApp()
  const agent = findAgent(agents, session.agentId)
  return (
    <button
      type="button"
      onClick={() => openSession(session.id)}
      className="flex w-full flex-col gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5 text-left transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--bg-hover)]"
    >
      <div className="flex items-center gap-2">
        <StatusDot status={session.status} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-slate-200">
          {session.title}
        </span>
        <span className="shrink-0 text-[10px] text-slate-500">
          {agent?.name ?? session.agentId}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-500">
        <span>{session.mode === 'window' ? 'GUI' : 'CLI'}</span>
        <span>{STATUS_LABEL[session.status]}</span>
        <span>运行 {duration(session)}</span>
        {session.pid && <span className="font-mono">pid {session.pid}</span>}
        {session.mode === 'window' && (
          <span className="font-mono">
            {session.hwnd ? `0x${session.hwnd.toString(16)}` : '等待窗口'}
          </span>
        )}
      </div>
      {session.mode === 'window' && (
        <div className="truncate text-[10.5px] text-slate-600">
          {session.windowTitle ?? '—'}
        </div>
      )}
      <div className="truncate text-[10.5px] text-slate-600">{session.cwd}</div>
    </button>
  )
}

export function ActivityView() {
  const { sessions } = useApp()
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [filter, setFilter] = useState<'' | ActivityKind>('')

  useEffect(() => {
    let alive = true
    void window.awp.activity.list().then((next) => {
      if (alive) setEvents(next)
    })
    const off = window.awp.onActivityNew((event) => {
      setEvents((current) => [event, ...current].slice(0, 300))
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const running = useMemo(
    () => sessions.filter((session) => session.status === 'running'),
    [sessions]
  )
  const visible = useMemo(
    () => (filter ? events.filter((event) => event.kind === filter) : events),
    [events, filter]
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--border-default)] px-4">
        <span className="text-[13px] font-medium text-slate-200">活动</span>
        <span className="text-[10.5px] text-slate-500">
          {running.length} 个会话运行中
        </span>
        <div className="ml-auto flex items-center gap-1">
          {FILTERS.map((item) => (
            <button
              key={item.id || 'all'}
              type="button"
              onClick={() => setFilter(item.id)}
              className={cn(
                'rounded px-2 py-1 text-[11px] transition-colors',
                filter === item.id
                  ? 'bg-[var(--bg-selected)] text-slate-100'
                  : 'text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300'
              )}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              void window.awp.activity.clear()
              setEvents([])
            }}
            className="ml-2 rounded px-2 py-1 text-[11px] text-slate-500 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-300"
          >
            清空
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="w-[300px] shrink-0 overflow-y-auto border-r border-[var(--border-default)] p-3">
          <div className="mb-2 text-[10.5px] uppercase tracking-wide text-slate-600">
            运行中
          </div>
          <div className="space-y-2">
            {running.length === 0 && (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] px-3 py-6 text-center text-[11.5px] text-slate-600">
                当前没有运行中的会话
              </div>
            )}
            {running.map((session) => (
              <LiveCard key={session.id} session={session} />
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="mb-2 text-[10.5px] uppercase tracking-wide text-slate-600">
            时间线 · 最近 {visible.length} 条
          </div>
          {visible.length === 0 && (
            <div className="py-10 text-center text-[11.5px] text-slate-600">
              暂无活动。启动一个会话后，这里会显示进程、窗口与文件变化。
            </div>
          )}
          <div className="space-y-1">
            {visible.map((event) => {
              const meta = KIND_META[event.kind]
              const session = sessions.find((item) => item.id === event.sessionId)
              return (
                <button
                  key={event.id}
                  type="button"
                  disabled={!session}
                  onClick={() => session && useApp.getState().openSession(session.id)}
                  className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <span className="w-[62px] shrink-0 pt-0.5 font-mono text-[10.5px] text-slate-600">
                    {clock(event.ts)}
                  </span>
                  <span
                    className={cn(
                      'mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9.5px]',
                      meta.className
                    )}
                  >
                    {meta.label}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate text-[12px] text-slate-300">
                        {event.message}
                      </span>
                      <span className="shrink-0 truncate text-[10.5px] text-slate-600">
                        {event.sessionTitle}
                      </span>
                    </span>
                    {event.detail && (
                      <span className="block truncate font-mono text-[10.5px] text-slate-600">
                        {event.detail}
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
