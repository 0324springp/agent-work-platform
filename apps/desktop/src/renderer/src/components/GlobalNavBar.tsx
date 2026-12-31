import { useEffect, useRef, useState } from 'react'
import { cn } from '@awp/ui'
import { resolveAppVersion, useApp } from '../store'

export function GlobalNavBar({
  onOpenDoctor,
  onOpenSettings
}: {
  onOpenDoctor: () => void
  onOpenSettings: () => void
}) {
  const { shellTab, setShellTab, sessions, agents, bridgeStatus, appInfo, updateState } =
    useApp()
  const version = resolveAppVersion(appInfo, updateState)
  const [versionOpen, setVersionOpen] = useState(false)
  const brandRef = useRef<HTMLDivElement>(null)

  // 版本弹层：点击外部或按 Esc 收起
  useEffect(() => {
    if (!versionOpen) return undefined
    const onMouseDown = (event: MouseEvent): void => {
      if (brandRef.current && !brandRef.current.contains(event.target as Node)) {
        setVersionOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setVersionOpen(false)
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [versionOpen])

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
        <div
          ref={brandRef}
          className="relative flex items-center border-r border-[var(--border-default)] pr-3"
        >
          <button
            type="button"
            onClick={() => setVersionOpen((open) => !open)}
            aria-expanded={versionOpen}
            aria-haspopup="dialog"
            title="查看版本信息"
            className={cn(
              'flex items-center gap-2 rounded-md px-1.5 py-1 -ml-1.5 transition-colors',
              versionOpen ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
            )}
          >
            <span className="grid size-5 place-items-center rounded bg-gradient-to-br from-[var(--accent)] to-[var(--accent-violet)] text-[10px] font-bold text-white">
              A
            </span>
            <span className="text-[13px] font-semibold text-slate-100">AgentWorkPlatform</span>
          </button>

          {versionOpen && (
            <div
              role="dialog"
              aria-label="版本信息"
              className="absolute left-0 top-full z-50 mt-2 w-64 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-3 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-medium text-slate-200">
                    AgentWorkPlatform
                  </div>
                  <div className="text-[11px] text-slate-500">当前版本</div>
                </div>
                <span className="shrink-0 rounded-md border border-[var(--border-accent)] bg-[var(--bg-accent-soft)] px-2 py-0.5 font-mono text-[12px] text-slate-100">
                  {version ? `v${version}` : '…'}
                </span>
              </div>
              {appInfo && (
                <dl className="mt-2.5 space-y-1 border-t border-[var(--border-default)] pt-2.5 text-[11px]">
                  {[
                    ['Electron', appInfo.electron],
                    ['Chromium', appInfo.chrome],
                    ['Node', appInfo.node],
                    ['平台', appInfo.platform]
                  ].map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-3">
                      <dt className="text-slate-500">{label}</dt>
                      <dd className="truncate font-mono text-slate-400">{value || '—'}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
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

          <button
            type="button"
            onClick={() => setShellTab('agent')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
              shellTab === 'agent'
                ? 'bg-[var(--bg-selected)] text-slate-100 ring-1 ring-inset ring-[var(--border-accent)]'
                : 'text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
            )}
          >
            <span>Agent</span>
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
