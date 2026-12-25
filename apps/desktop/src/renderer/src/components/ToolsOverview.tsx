import { useState } from 'react'
import { cn } from '@awp/ui'
import { useApp } from '../store'

type FilterMode = 'all' | 'available' | 'running'

export function ToolsOverview() {
  const { agents, sessions, openOrLaunchTool } = useApp()
  const [filter, setFilter] = useState<FilterMode>('all')

  const guiAgents = agents.filter((a) => a.control === 'window')
  const isRunning = (agentId: string) =>
    sessions.some((s) => s.mode === 'window' && s.agentId === agentId && s.status === 'running')

  const availableCount = guiAgents.filter((a) => a.available).length
  const runningCount = guiAgents.filter((a) => isRunning(a.id)).length

  const filtered = guiAgents.filter((a) => {
    if (filter === 'available') return a.available
    if (filter === 'running') return isRunning(a.id)
    return true
  })

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-[18px] font-semibold text-slate-100">已识别的 GUI 工具</h2>
          <p className="mt-1 text-[12px] text-slate-500">
            GUI 工具独立于项目工作区。点击启动会直接拉起外部软件并打开控制面板 Tab（不做缩略图、不自动嵌入），需要时可手动选择嵌入。
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {(
            [
              ['all', `全部 (${guiAgents.length})`],
              ['available', `已安装 (${availableCount})`],
              ['running', `运行中 (${runningCount})`]
            ] as Array<[FilterMode, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                'rounded-full border px-3 py-1 text-[11.5px] transition-colors',
                filter === key
                  ? 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)] text-slate-100'
                  : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-400 hover:text-slate-200'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(272px,1fr))] gap-3.5">
        {filtered.map((agent) => {
          const session = sessions.find(
            (s) => s.mode === 'window' && s.agentId === agent.id && s.status === 'running'
          )
          const running = Boolean(session)
          const pathText =
            agent.resolvedPath ??
            agent.msixTarget?.aumid ??
            (agent.available ? '已检测到安装目录' : '未检测到安装路径')
          return (
            <div
              key={agent.id}
              className={cn(
                'flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] p-4 transition-colors hover:border-[var(--border-accent)]',
                !agent.available && 'opacity-70'
              )}
            >
              <div className="flex items-start gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[var(--accent-violet)] to-[var(--accent)] text-[15px] font-bold text-white">
                  {agent.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13.5px] font-semibold text-slate-100">
                      {agent.name}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[9.5px]',
                        agent.msix
                          ? 'bg-[var(--bg-fuchsia-soft)] text-fuchsia-200'
                          : 'bg-[var(--bg-chip)] text-slate-400'
                      )}
                    >
                      {agent.msix ? 'GUI·MSIX' : 'GUI'}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-slate-500">
                    {agent.description ?? '独立桌面 GUI 工具，可在本工作台按需拉起或嵌入。'}
                  </div>
                </div>
              </div>

              <div
                className="truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1.5 font-mono text-[10.5px] text-slate-400"
                title={pathText}
              >
                {pathText}
              </div>

              <div className="mt-auto flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11.5px] text-slate-400">
                  <span
                    className={cn(
                      'inline-block size-1.5 rounded-full',
                      running ? 'bg-emerald-400' : agent.available ? 'bg-slate-500' : 'bg-slate-700'
                    )}
                  />
                  {running
                    ? `运行中${session?.pid ? ` · PID ${session.pid}` : ''}`
                    : agent.available
                      ? agent.resolvedVersion
                        ? `已安装 ${agent.resolvedVersion}`
                        : '已安装'
                      : '未安装'}
                </span>

                <button
                  type="button"
                  disabled={!agent.available}
                  onClick={() => void openOrLaunchTool(agent.id)}
                  className={cn(
                    'rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
                    running
                      ? 'bg-[var(--bg-primary)] text-white hover:bg-[var(--bg-primary-hover)]'
                      : agent.available
                        ? 'bg-[var(--bg-success)] text-emerald-300 hover:bg-[var(--bg-success-hover)]'
                        : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                  )}
                >
                  {running ? '打开控制页' : agent.available ? '启动工具' : '未安装'}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {filtered.length === 0 && (
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-6 py-10 text-center text-[12.5px] text-slate-500">
          当前筛选条件下没有匹配的 GUI 工具
        </div>
      )}
    </div>
  )
}
