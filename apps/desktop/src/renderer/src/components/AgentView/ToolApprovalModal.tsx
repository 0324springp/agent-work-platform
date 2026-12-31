import type {
  NativeAgentApprovalDecision,
  NativeAgentToolApprovalRequest
} from '@awp/core'
import { cn } from '@awp/ui'

export function ToolApprovalModal({
  request,
  onRespond
}: {
  request: NativeAgentToolApprovalRequest
  onRespond: (decision: NativeAgentApprovalDecision) => void
}) {
  const isHigh = request.risk === 'high'

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/65 p-4 backdrop-blur-xs">
      <div
        role="alertdialog"
        aria-label="工具执行确认"
        className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold text-slate-100">请求执行工具</h3>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[10px] font-medium',
                  isHigh
                    ? 'bg-[var(--bg-danger-soft)] text-rose-300 ring-1 ring-inset ring-[var(--border-danger)]'
                    : 'bg-[var(--bg-warning)] text-amber-300 ring-1 ring-inset ring-[var(--border-warning)]'
                )}
              >
                {isHigh ? '高风险' : '写操作'}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] text-slate-300">{request.summary}</p>
          </div>
          <span className="shrink-0 rounded bg-[var(--bg-chip)] px-2 py-0.5 font-mono text-[10.5px] text-slate-400">
            {request.toolName}
          </span>
        </div>

        <pre className="mt-3 max-h-56 overflow-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
          {request.argsPreview}
        </pre>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onRespond('deny')}
            className="rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3.5 py-1.5 text-[12px] text-rose-200 hover:brightness-110"
          >
            拒绝
          </button>
          <button
            type="button"
            onClick={() => onRespond('allow_session')}
            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-1.5 text-[12px] text-slate-200 hover:bg-[var(--bg-hover)]"
          >
            本会话允许 {request.toolName}
          </button>
          <button
            type="button"
            onClick={() => onRespond('allow_once')}
            className="rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--bg-primary-hover)]"
          >
            仅本次允许
          </button>
        </div>
      </div>
    </div>
  )
}
