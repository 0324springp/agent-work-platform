import type { SessionRecord } from '@awp/core'
import { findAgent, findWorkspace, useApp } from '../store'
import { STATUS_LABEL, StatusDot } from './StatusDot'
import { terminalSizes } from '../terminal-sizes'

function formatTime(ts: number | null): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

function duration(session: SessionRecord): string {
  const end = session.endedAt ?? Date.now()
  const start = session.startedAt
  if (!start) return '—'
  const seconds = Math.max(0, Math.floor((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10.5px] uppercase tracking-wide text-slate-600">{label}</span>
      <span
        className={`break-all text-[12px] text-slate-300 ${mono ? 'font-mono text-[11px]' : ''}`}
      >
        {value}
      </span>
    </div>
  )
}

export function Inspector({ session, width }: { session: SessionRecord; width: number }) {
  const { agents, workspaces, stopSession, restartSession, removeSession, focusWindow } = useApp()
  const agent = findAgent(agents, session.agentId)
  const workspace = findWorkspace(workspaces, session.workspaceId)
  const running = session.status === 'running'

  const onRestart = (): void => {
    const size = terminalSizes.get(session.id) ?? { cols: 100, rows: 30 }
    void restartSession(session.id, size.cols, size.rows)
  }

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col border-l border-[var(--border-default)] bg-[var(--bg-sidebar)]"
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-default)] px-3">
        <span className="text-[12px] font-medium text-slate-300">会话详情</span>
        <span className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <StatusDot status={session.status} />
          {STATUS_LABEL[session.status]}
          {session.endedAt && !session.settledAt && (
            <span className="rounded bg-[var(--bg-warning)] px-1.5 py-0.5 text-[9.5px] text-amber-300">
              待收尾
            </span>
          )}
        </span>
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto p-3">
        <Row label="Agent" value={`${agent?.name ?? session.agentId}`} />
        {agent?.resolvedVersion && <Row label="版本" value={agent.resolvedVersion} mono />}
        <Row label="工作区" value={workspace?.name ?? '—'} />
        <Row label="工作目录" value={session.cwd} mono />
        <Row label="启动命令" value={session.argv.join(' ')} mono />
        <Row label="模式" value={session.mode} mono />
        {session.mode === 'window' && (
          <>
            <Row label="进程 PID" value={session.pid ? String(session.pid) : '—'} mono />
            <Row
              label="窗口句柄"
              value={session.hwnd ? `0x${session.hwnd.toString(16)}` : '等待窗口'}
              mono
            />
            <Row label="窗口标题" value={session.windowTitle ?? '—'} />
          </>
        )}
        <Row label="开始时间" value={formatTime(session.startedAt ?? session.createdAt)} />
        {session.status === 'waiting' && (
          <Row
            label="等待原因"
            value={session.waitingReason ?? '等待你的确认'}
          />
        )}
        {session.status === 'waiting' && session.waitingSince && (
          <Row
            label="已等待"
            value={formatTime(session.waitingSince)}
          />
        )}
        <Row label="进程退出" value={formatTime(session.endedAt)} />
        <Row label="收尾完成" value={formatTime(session.settledAt)} />
        <Row label="运行时长" value={duration(session)} />
        <Row
          label="退出码"
          value={session.exitCode === null ? '—' : String(session.exitCode)}
          mono
        />
        <Row label="会话 ID" value={session.id} mono />
      </div>

      <div className="shrink-0 space-y-1 border-t border-[var(--border-default)] p-2">
        {session.mode === 'window' && (
          <button
            type="button"
            disabled={!session.hwnd}
            onClick={() => void focusWindow(session.id)}
            className="w-full rounded-md bg-[var(--bg-primary)] px-3 py-1.5 text-[12px] text-white transition-colors hover:bg-[var(--bg-primary-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-button)] disabled:text-slate-600"
          >
            聚焦窗口
          </button>
        )}
        {running ? (
          <button
            type="button"
            onClick={() => void stopSession(session.id)}
            className="w-full rounded-md bg-[var(--bg-danger)] px-3 py-1.5 text-[12px] text-rose-300 transition-colors hover:bg-[var(--bg-danger-hover)]"
          >
            {session.mode === 'window' ? '停止会话' : '停止会话（强杀进程树）'}
          </button>
        ) : (
          <button
            type="button"
            onClick={onRestart}
            className="w-full rounded-md bg-[var(--bg-success)] px-3 py-1.5 text-[12px] text-emerald-300 transition-colors hover:bg-[var(--bg-success-hover)]"
          >
            重新启动
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (window.confirm('删除该会话及其终端回放？')) void removeSession(session.id)
          }}
          className="w-full rounded-md px-3 py-1.5 text-[12px] text-slate-500 transition-colors hover:bg-[var(--bg-hover)] hover:text-slate-300"
        >
          删除会话
        </button>
        {session.archiveSessionId && (
          <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-2 text-[10.5px] leading-relaxed text-slate-500">
            已与归档记录关联，历史视图里可查看完整 transcript
          </div>
        )}
      </div>
    </aside>
  )
}
