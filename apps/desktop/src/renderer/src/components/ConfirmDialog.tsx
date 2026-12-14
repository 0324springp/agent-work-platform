import { useApp } from '../store'

/**
 * 破坏性操作的二次确认弹窗。
 *
 * 注意真正的拦截在主进程：这个弹窗只是「用户同意」的表达，
 * 主进程还会校验挑战令牌，没拿到有效令牌的破坏性调用一律拒绝。
 */
export function ConfirmDialog() {
  const pending = useApp((state) => state.pendingConfirmation)
  const settle = useApp((state) => state.settleConfirmation)

  if (!pending) return null

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/60 backdrop-blur-sm"
      onClick={() => settle(false)}
    >
      <div
        className="w-[460px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-[var(--border-default)] px-4 py-3">
          <div className="text-[13.5px] font-medium text-slate-200">
            需要确认这次操作
          </div>
          <div className="mt-1 text-[11.5px] text-slate-500">
            通道 <span className="font-mono text-slate-400">{pending.channel}</
            span> · 判定等级 
            <span className="text-amber-400">{pending.capability}</span>
          </div>
        </div>

        <div className="space-y-2.5 px-4 py-3">
          <div className="text-[12.5px] leading-relaxed text-slate-300">
            {pending.summary}
          </div>

          {pending.paths.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] text-slate-500">涉及路径</div>
              <div className="max-h-[160px] space-y-1 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] p-2">
                {pending.paths.map((item) => (
                  <div
                    key={item.argument + item.resolved}
                    className="flex items-center gap-2 font-mono text-[11px]"
                  >
                    <span
                      className={
                        item.inside
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }
                    >
                      {item.inside ? '在根内' : '越界'}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-slate-400">
                      {item.resolved}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="text-[11px] leading-relaxed text-slate-500">
            确认后主进程会校验一次性令牌；令牌不匹配或超时，这次操作仍会被拒绝。
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-default)] px-4 py-2.5">
          <button
            type="button"
            onClick={() => settle(false)}
            className="rounded-md px-3 py-1.5 text-[12.5px] text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => settle(true)}
            className="rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[12.5px] text-white hover:bg-[var(--bg-primary-hover)]"
          >
            确认执行
          </button>
        </div>
      </div>
    </div>
  )
}
