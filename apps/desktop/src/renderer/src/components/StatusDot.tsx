import type { SessionStatus } from '@awp/core'
import { cn } from '@awp/ui'

const COLORS: Record<SessionStatus, string> = {
  idle: 'bg-slate-500',
  running: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]',
  waiting: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]',
  done: 'bg-sky-400',
  error: 'bg-rose-500',
  killed: 'bg-slate-600'
}

export const STATUS_LABEL: Record<SessionStatus, string> = {
  idle: '未启动',
  running: '运行中',
  waiting: '等待中',
  done: '已完成',
  error: '异常退出',
  killed: '已停止'
}

export function StatusDot({ status, className }: { status: SessionStatus; className?: string }) {
  return (
    <span
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        COLORS[status],
        (status === 'running' || status === 'waiting') && 'animate-pulse',
        className
      )}
    />
  )
}
