import { useMemo } from 'react'
import type { ChangeFile } from '@awp/core'
import { cn } from '@awp/ui'

/** 把 patch 拆成 header + 多个 hunk，便于逐 hunk 渲染与操作 */
export function splitPatch(patch: string): { header: string[]; hunks: string[][] } {
  const header: string[] = []
  const hunks: string[][] = []
  let current: string[] | null = null
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@ ')) {
      if (current) hunks.push(current)
      current = [line]
    } else if (current) {
      current.push(line)
    } else {
      header.push(line)
    }
  }
  if (current) hunks.push(current)
  return { header, hunks }
}

/**
 * 逐 hunk 渲染 unified diff。
 *
 * 审阅视图与首次运行向导共用这一个组件：
 * 演示模式渲染的是内存里的样例改动，真实模式渲染的是主进程下发的改动集合，
 * 两边的观感与操作完全一致。
 *
 * onHunk 是可选的回调：传了就给出「接受 / 回滚」按钮，
 * 调用方自己决定这个动作落到哪里（真实模式走 changes:* 通道与二次确认，
 * 演示模式只改内存）。
 */
export function PatchLines({
  patch,
  file,
  onHunk
}: {
  patch: string
  file?: ChangeFile
  onHunk?: (index: number, action: 'accept' | 'revert') => void
}) {
  const parsed = useMemo(() => splitPatch(patch), [patch])
  const canHunk = file && (file.status === 'modified' || file.status === 'renamed')
  return (
    <div className="max-h-[52vh] overflow-auto">
      <pre className="p-0 text-[11px] leading-[1.55]">
        {parsed.header.map((line, i) => (
          <div key={`h-${i}`} className="px-3 text-slate-600">
            {line}
          </div>
        ))}
        {parsed.hunks.map((hunk, index) => {
          const meta = file?.hunks.find((item) => item.index === index)
          const status = meta?.status ?? 'pending'
          return (
            <div
              key={`k-${index}`}
              className={cn('border-t border-[var(--border-subtle)]', status === 'reverted' && 'opacity-50')}
            >
              <div className="flex items-center gap-2 bg-[var(--bg-subbar)] px-3 py-1">
                <span className="font-mono text-[10.5px] text-sky-400">{hunk[0]}</span>
                {meta && (
                  <span className="text-[10px] text-slate-600">
                    +{meta.additions} / -{meta.deletions}
                  </span>
                )}
                {status !== 'pending' && (
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 text-[9.5px]',
                      status === 'accepted'
                        ? 'bg-[var(--bg-success)] text-emerald-300'
                        : 'bg-[var(--bg-danger)] text-rose-300'
                    )}
                  >
                    {status === 'accepted' ? '已接受' : '已回滚'}
                  </span>
                )}
                {canHunk && onHunk && (
                  <span className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onHunk(index, 'accept')}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-[var(--bg-success)] hover:text-emerald-300"
                    >
                      接受
                    </button>
                    <button
                      type="button"
                      onClick={() => onHunk(index, 'revert')}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-[var(--bg-danger)] hover:text-rose-300"
                    >
                      回滚
                    </button>
                  </span>
                )}
              </div>
              {hunk.slice(1).map((line, i) => {
                const color = line.startsWith('+')
                  ? 'text-emerald-300/90 bg-emerald-500/5'
                  : line.startsWith('-')
                    ? 'text-rose-300/90 bg-rose-500/5'
                    : 'text-slate-500'
                return (
                  <div key={`l-${i}`} className={cn('whitespace-pre-wrap px-3', color)}>
                    {line || ' '}
                  </div>
                )
              })}
            </div>
          )
        })}
      </pre>
    </div>
  )
}
