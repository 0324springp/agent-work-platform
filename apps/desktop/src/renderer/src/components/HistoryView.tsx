import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  ArchiveSearchHit,
  ArchiveStats,
  HistorySession,
  TranscriptEvent
} from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, runConfirmed, useApp } from '../store'
import { STATUS_LABEL, StatusDot } from './StatusDot'

function formatTime(ts: number | null): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

function compact(value: number): string {
  if (!value) return '0'
  return new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(
    value
  )
}

const EVENT_STYLE: Record<
  string,
  { label: string; badge: string; border: string }
> = {
  message: {
    label: '消息',
    badge: 'bg-[var(--bg-button)] text-slate-300',
    border: 'border-[var(--border-strong)]'
  },
  reasoning: {
    label: '推理',
    badge: 'bg-[var(--bg-violet-soft)] text-violet-300',
    border: 'border-[var(--border-violet)]'
  },
  tool_call: {
    label: '工具调用',
    badge: 'bg-[var(--bg-warning)] text-amber-300',
    border: 'border-[var(--border-warning)]'
  },
  tool_result: {
    label: '工具结果',
    badge: 'bg-[var(--bg-success)] text-emerald-300',
    border: 'border-[var(--border-success)]'
  },
  file_edit: {
    label: '文件改动',
    badge: 'bg-[var(--bg-fuchsia-soft)] text-fuchsia-300',
    border: 'border-[var(--bg-fuchsia-hover)]'
  },
  approval: {
    label: '等待确认',
    badge: 'bg-[var(--bg-warning)] text-amber-200',
    border: 'border-[var(--border-warning)]'
  },
  error: {
    label: '错误',
    badge: 'bg-[var(--bg-danger)] text-rose-300',
    border: 'border-[var(--border-danger-hover)]'
  }
}

function roleLabel(role: string | null): string {
  if (role === 'user') return '用户'
  if (role === 'assistant') return '助手'
  if (role === 'tool') return '工具'
  if (role === 'system') return '系统'
  return ''
}

function EventRow({ event, highlight }: { event: TranscriptEvent; highlight: boolean }) {
  const style = EVENT_STYLE[event.type] ?? EVENT_STYLE.message
  const collapsible = event.type === 'tool_call' || event.type === 'tool_result'
  return (
    <div
      id={'event-' + event.id}
      className={cn(
        'rounded-lg border bg-[var(--bg-card)] px-3 py-2 transition-colors',
        style.border,
        highlight && 'ring-1 ring-[var(--accent)]'
      )}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
        <span className={cn('rounded px-1.5 py-0.5', style.badge)}>{style.label}</span>
        {event.role && <span className="text-slate-500">{roleLabel(event.role)}</span>}
        {event.toolName && (
          <span className="font-mono text-slate-400">{event.toolName}</span>
        )}
        {event.origin === 'live' && (
          <span className="rounded bg-[var(--bg-info-soft)] px-1.5 py-0.5 text-slate-400">
            实时
          </span>
        )}
        <span className="ml-auto text-slate-600">
          {new Date(event.ts).toLocaleTimeString()}
        </span>
      </div>
      {collapsible ? (
        <details>
          <summary className="cursor-pointer select-none text-[11.5px] text-slate-500 hover:text-slate-300">
            展开 / 收起（{event.text.length.toLocaleString()} 字符）
          </summary>
          <pre className="mt-1.5 max-h-[420px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-slate-300">
            {event.text}
          </pre>
        </details>
      ) : (
        <div
          className={cn(
            'whitespace-pre-wrap break-words text-[12.5px] leading-relaxed',
            event.type === 'reasoning' ? 'text-slate-500' : 'text-slate-300'
          )}
        >
          {event.text}
        </div>
      )}
    </div>
  )
}

function HistoryRow({
  session,
  active,
  agentName,
  onClick
}: {
  session: HistorySession
  active: boolean
  agentName: string
  onClick: () => void
}) {
  const live = session.kind === 'live'
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full rounded-md border px-2.5 py-2 text-left transition-colors',
        active
          ? 'border-[var(--border-info)] bg-[var(--bg-selected)]'
          : 'border-transparent hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]'
      )}
    >
      <div className="flex items-center gap-1.5">
        {live && session.status && <StatusDot status={session.status} />}
        <span className="min-w-0 flex-1 truncate text-[12px] text-slate-200">
          {session.title}
        </span>
        <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 py-0.5 text-[9.5px] text-slate-500">
          {agentName}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-600">
        <span>{formatTime(session.startedAt).slice(0, 16)}</span>
        {live && session.status && (
          <span className="text-slate-500">{STATUS_LABEL[session.status]}</span>
        )}
        {session.model && <span className="truncate">{session.model}</span>}
        <span className="ml-auto shrink-0">{compact(session.eventCount)} 条</span>
      </div>
    </button>
  )
}

/**
 * 统一历史视图。
 *
 * live 会话（正在跑的）与归档会话（Agent 自己落盘的）合并成一份列表，
 * 已经配对上的两者只显示一条，避免同一段对话出现两次。
 */
export function HistoryView() {
  const { agents, openSession, setView, historyTarget, clearHistoryTarget } = useApp()
  const [sessions, setSessions] = useState<HistorySession[]>([])
  const [stats, setStats] = useState<ArchiveStats | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [events, setEvents] = useState<TranscriptEvent[]>([])
  const [hits, setHits] = useState<ArchiveSearchHit[]>([])
  const [query, setQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState('')
  const [focusEvent, setFocusEvent] = useState<number | null>(null)
  const [loadingEvents, setLoadingEvents] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    const [nextSessions, nextStats] = await Promise.all([
      window.awp.history.list({ agentId: agentFilter || undefined, limit: 300 }),
      window.awp.archive.stats()
    ])
    setSessions(nextSessions)
    setStats(nextStats)
    setSelectedId((current) => {
      // 有跳转目标时优先定位到它
      if (historyTarget && nextSessions.some((session) => session.id === historyTarget)) {
        return historyTarget
      }
      if (current && nextSessions.some((session) => session.id === current)) return current
      return nextSessions[0]?.id ?? null
    })
  }, [agentFilter, historyTarget])

  useEffect(() => {
    void refresh()
    const offChanged = window.awp.onArchiveChanged(() => {
      void refresh()
    })
    return offChanged
  }, [refresh])

  // 从审阅队列点「打开归档记录」进来时，定位到那一条
  useEffect(() => {
    if (!historyTarget) return
    setSelectedId(historyTarget)
    setFocusEvent(null)
    clearHistoryTarget()
  }, [historyTarget, clearHistoryTarget])

  useEffect(() => {
    if (!selectedId) {
      setEvents([])
      return
    }
    let alive = true
    setLoadingEvents(true)
    void window.awp.history
      .events({ sessionId: selectedId, offset: 0, limit: 5000, source: 'auto' })
      .then((next) => {
        if (alive) setEvents(next)
      })
      .finally(() => {
        if (alive) setLoadingEvents(false)
      })
    return () => {
      alive = false
    }
  }, [selectedId])

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setHits([])
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      void window.awp.archive
        .search({ query: text, agentId: agentFilter || undefined, limit: 80 })
        .then((next) => {
          if (alive) setHits(next)
        })
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query, agentFilter])

  useEffect(() => {
    if (!focusEvent || events.length === 0) return
    const element = document.getElementById('event-' + focusEvent)
    element?.scrollIntoView({ block: 'center' })
  }, [events, focusEvent])

  const visibleSessions = useMemo(
    () => (agentFilter ? sessions.filter((session) => session.agentId === agentFilter) : sessions),
    [agentFilter, sessions]
  )
  const selected = sessions.find((session) => session.id === selectedId) ?? null
  const agentIds = useMemo(() => [...new Set(sessions.map((session) => session.agentId))], [sessions])
  const totalTokens = stats ? stats.inputTokens + stats.outputTokens : 0

  const onOpenLive = (session: HistorySession): void => {
    // live 会话：回到工作台并聚焦该会话
    openSession(session.id)
    setView('workspace')
  }

  const onRemove = async (): Promise<void> => {
    if (!selected) return
    if (selected.kind === 'live') {
      if (!window.confirm('解除这个 live 会话与归档会话的关联？')) return
      await window.awp.archive.unlinkSession(selected.id)
    } else {
      if (!window.confirm('从归档中删除「' + selected.title + '」？（不会删除原始会话文件）')) return
      await runConfirmed(() => window.awp.archive.remove(selected.id))
    }
    setSelectedId(null)
    await refresh()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-app)]">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--border-default)] px-4">
        <div>
          <div className="text-[13px] font-medium text-slate-200">历史归档</div>
          <div className="text-[10.5px] text-slate-500">
            实时会话与 Agent 落盘记录合并 · 全文检索
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2 text-[10.5px] text-slate-500">
          {stats && (
            <>
              <span>{stats.sessions} 个归档会话</span>
              <span className="text-slate-700">·</span>
              <span>{visibleSessions.length} 条统一记录</span>
              <span className="text-slate-700">·</span>
              <span>{compact(totalTokens)} tokens</span>
            </>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md bg-[var(--bg-button)] px-2.5 py-1 text-[11.5px] text-slate-300 transition-colors hover:bg-[var(--bg-button-hover)]"
          >
            刷新
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[300px] shrink-0 flex-col border-r border-[var(--border-default)]">
          <div className="space-y-2 border-b border-[var(--border-default)] p-2.5">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="全文搜索：消息 / 工具输出…"
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2.5 py-1.5 text-[12px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-[var(--accent)]"
            />
            <select
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 py-1 text-[11.5px] text-slate-300 outline-none focus:border-[var(--accent)]"
            >
              <option value="">全部 Agent（{sessions.length}）</option>
              {agentIds.map((id) => (
                <option key={id} value={id}>
                  {findAgent(agents, id)?.name ?? id}（
                  {sessions.filter((session) => session.agentId === id).length}）
                </option>
              ))}
            </select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {query.trim() ? (
              <>
                <div className="px-1.5 py-1 text-[10.5px] text-slate-500">
                  {hits.length} 条匹配
                </div>
                {hits.map((hit) => (
                  <button
                    key={hit.eventId}
                    type="button"
                    onClick={() => {
                      setSelectedId(hit.sessionId)
                      setFocusEvent(hit.eventId)
                    }}
                    className="mb-1 w-full rounded-md px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[11.5px] text-slate-200">
                        {hit.sessionTitle}
                      </span>
                      <span className="shrink-0 text-[9.5px] text-slate-600">
                        {findAgent(agents, hit.agentId)?.name ?? hit.agentId}
                      </span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-[10.5px] leading-relaxed text-slate-500">
                      {hit.snippet}
                    </div>
                  </button>
                ))}
                {hits.length === 0 && (
                  <div className="px-2 py-6 text-center text-[11.5px] text-slate-600">
                    没有匹配结果
                  </div>
                )}
              </>
            ) : (
              <>
                {visibleSessions.map((session) => (
                  <HistoryRow
                    key={session.id}
                    session={session}
                    active={session.id === selectedId}
                    agentName={findAgent(agents, session.agentId)?.name ?? session.agentId}
                    onClick={() => {
                      setSelectedId(session.id)
                      setFocusEvent(null)
                    }}
                  />
                ))}
                {visibleSessions.length === 0 && (
                  <div className="px-2 py-8 text-center text-[11.5px] leading-relaxed text-slate-600">
                    还没有历史记录
                    <br />
                    启动一个会话即可自动归档
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          {selected ? (
            <>
              <div className="shrink-0 border-b border-[var(--border-default)] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-200">
                    {selected.title}
                  </span>
                  {selected.kind === 'live' && (
                    <button
                      type="button"
                      onClick={() => onOpenLive(selected)}
                      className="rounded bg-[var(--bg-primary)] px-2 py-0.5 text-[10.5px] text-white transition-colors hover:bg-[var(--bg-primary-hover)]"
                    >
                      回到会话
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onRemove()}
                    className="rounded px-2 py-0.5 text-[10.5px] text-slate-600 hover:bg-[var(--bg-danger)] hover:text-rose-300"
                  >
                    {selected.kind === 'live' ? '解除关联' : '移出归档'}
                  </button>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-600">
                  <span>{findAgent(agents, selected.agentId)?.name ?? selected.agentId}</span>
                  {selected.status && (
                    <span className="text-slate-500">{STATUS_LABEL[selected.status]}</span>
                  )}
                  {selected.model && <span>{selected.model}</span>}
                  <span>{formatTime(selected.startedAt)}</span>
                  <span className="truncate" title={selected.cwd ?? ''}>
                    {selected.cwd ?? '—'}
                  </span>
                  <span>
                    {compact(selected.inputTokens)} in / {compact(selected.outputTokens)} out
                  </span>
                  {selected.cost !== null && selected.cost > 0 && (
                    <span>${selected.cost.toFixed(5)}</span>
                  )}
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {loadingEvents && (
                  <div className="py-8 text-center text-[11.5px] text-slate-600">加载事件…</div>
                )}
                {!loadingEvents && events.length === 0 && (
                  <div className="py-8 text-center text-[11.5px] text-slate-600">
                    这个会话没有可展示的事件
                  </div>
                )}
                {events.map((event) => (
                  <EventRow
                    key={event.id}
                    event={event}
                    highlight={event.id === focusEvent}
                  />
                ))}
              </div>
            </>
          ) : (
            <div className="grid flex-1 place-items-center text-center text-[12px] leading-relaxed text-slate-600">
              左侧选择一条记录
              <br />
              实时会话与归档记录会合并显示
            </div>
          )}
        </div>
      </div>
    </div>
  )
}