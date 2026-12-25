import { cn } from '@awp/ui'
import { useApp } from '../store'

export function GlobalNavBar({
  onOpenDoctor,
  onOpenSettings
}: {
  onOpenDoctor: () => void
  onOpenSettings: () => void
}) {
  const { shellTab, setShellTab, sessions, agents, bridgeStatus } = useApp()

  const cliRunning = sessions.filter(
    (s) => s.mode !== 'window' && (s.status === 'running' || s.status === 'waiting')
  ).length
  const guiRunning = sessions.filter(
    (s) => s.mode === 'window' && s.status === 'running'
  ).length
  const availableCount = agents.filter((a) => a.available).length

  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-sidebar)] px-3 select-none">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 border-r border-[var(--border-default)] pr-3">
          <div className="grid size-5 place-items-center rounded bg-gradient-to-br from-[var(--accent)] to-[var(--accent-violet)] text-[10px] font-bold text-white">
            A
          </div>
          <span className="text-[13px] font-semibold text-slate-100">AgentWorkPlatform</span>
        </div>

        <nav
          aria-label="全局板块切换"
          className="flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-0.5"
        >
          <button
            type="button"
            onClick={() => setShellTab('projects')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
              shellTab === 'projects'
                ? 'bg-[var(--bg-selected)] text-slate-100 ring-1 ring-inset ring-[var(--border-accent)]'
                : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
            )}
          >
            <span>项目</span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]',
                cliRunning > 0
                  ? 'bg-[var(--bg-success)] text-emerald-300'
                  : 'bg-[var(--bg-chip)] text-slate-500'
              )}
            >
              <span
                className={cn(
                  'inline-block size-1.5 rounded-full',
                  cliRunning > 0 ? 'bg-emerald-400' : 'bg-slate-600'
                )}
              />
              {cliRunning}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShellTab('tools')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
              shellTab === 'tools'
                ? 'bg-[var(--bg-selected)] text-slate-100 ring-1 ring-inset ring-[var(--border-accent)]'
                : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
            )}
          >
            <span>GUI 工具</span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]',
                guiRunning > 0
                  ? 'bg-[var(--bg-success)] text-emerald-300'
                  : 'bg-[var(--bg-chip)] text-slate-500'
              )}
            >
              <span
                className={cn(
                  'inline-block size-1.5 rounded-full',
                  guiRunning > 0 ? 'bg-emerald-400' : 'bg-slate-600'
                )}
              />
              {guiRunning}
            </span>
          </button>
        </nav>
      </div>

      <div className="flex items-center gap-2">
        {bridgeStatus && (
          <span
            role="status"
            title={bridgeStatus.message}
            className={cn(
              'flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px]',
              bridgeStatus.status === 'connected'
                ? 'border-[var(--border-success)] bg-[var(--bg-success)] text-emerald-300'
                : 'border-[var(--border-warning)] bg-[var(--bg-warning)] text-amber-300'
            )}
          >
            <span
              className={cn(
                'inline-block size-1.5 rounded-full',
                bridgeStatus.status === 'connected' ? 'bg-emerald-400' : 'bg-amber-400'
              )}
            />
            {bridgeStatus.status === 'unavailable' ? '桥接不可用' : bridgeStatus.message}
          </span>
        )}
        <button
          type="button"
          onClick={onOpenDoctor}
          className="flex items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-[12px] text-slate-300 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-slate-100"
        >
          <span>Agent 体检</span>
          <span className="rounded-full bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-slate-400">
            {availableCount}/{agents.length}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          className="rounded-md border border-transparent px-2.5 py-1 text-[12px] text-slate-300 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-slate-100"
        >
          设置
        </button>
      </div>
    </header>
  )
}
