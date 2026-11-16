import type { ReactNode } from 'react'
import { DEFAULT_TERMINAL_PREFS, TERMINAL_FONT_CHOICES } from '@awp/core'
import { cn } from '@awp/ui'
import { useApp } from '../store'

const WEIGHTS = [300, 400, 500, 600, 700]

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-[12.5px] text-slate-300">{title}</span>
        {hint && <span className="text-[11px] text-slate-600">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const prefs = useApp((state) => state.terminalPrefs)
  const setPrefs = useApp((state) => state.setTerminalPrefs)

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-[600px] flex-col overflow-hidden rounded-xl border border-[#243044] bg-[#0d1219] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#1b2230] px-4 py-3">
          <div>
            <div className="text-[13.5px] font-medium text-slate-200">终端外观</div>
            <div className="text-[11.5px] text-slate-500">
              内置 JetBrains Mono / Cascadia Code，无需系统安装
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1.5 text-[13px] text-slate-500 hover:bg-[#1b2230] hover:text-slate-200"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <Section title="字体">
            <div className="flex gap-1.5">
              {TERMINAL_FONT_CHOICES.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => void setPrefs({ fontFamily: choice.id })}
                  className={cn(
                    'flex-1 rounded-md border px-3 py-2 text-[12.5px] transition-colors',
                    prefs.fontFamily === choice.id
                      ? 'border-[#3b6fd4] bg-[#182a45] text-slate-100'
                      : 'border-[#243044] bg-[#111722] text-slate-400 hover:border-[#2f425e] hover:text-slate-200'
                  )}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </Section>

          <Section title="字号" hint={`${prefs.fontSize}px · Ctrl + = / - 快速调整`}>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={10}
                max={28}
                step={1}
                value={prefs.fontSize}
                onChange={(event) => void setPrefs({ fontSize: Number(event.target.value) })}
                className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[#243044] accent-[#4c8dff]"
              />
              <span className="w-10 text-right font-mono text-[12px] text-slate-400">
                {prefs.fontSize}
              </span>
            </div>
          </Section>

          <Section title="行高" hint={prefs.lineHeight.toFixed(2)}>
            <input
              type="range"
              min={1}
              max={2}
              step={0.05}
              value={prefs.lineHeight}
              onChange={(event) => void setPrefs({ lineHeight: Number(event.target.value) })}
              className="h-1 w-full cursor-pointer appearance-none rounded bg-[#243044] accent-[#4c8dff]"
            />
          </Section>

          <Section title="字重">
            <div className="flex gap-1.5">
              {WEIGHTS.map((weight) => (
                <button
                  key={weight}
                  type="button"
                  onClick={() => void setPrefs({ fontWeight: weight })}
                  className={cn(
                    'flex-1 rounded-md border px-2 py-1.5 text-[12px] transition-colors',
                    prefs.fontWeight === weight
                      ? 'border-[#3b6fd4] bg-[#182a45] text-slate-100'
                      : 'border-[#243044] bg-[#111722] text-slate-400 hover:text-slate-200'
                  )}
                >
                  {weight}
                </button>
              ))}
            </div>
          </Section>

          <Section title="光标闪烁">
            <button
              type="button"
              onClick={() => void setPrefs({ cursorBlink: !prefs.cursorBlink })}
              className={cn(
                'rounded-md border px-3 py-1.5 text-[12.5px] transition-colors',
                prefs.cursorBlink
                  ? 'border-[#3b6fd4] bg-[#182a45] text-slate-100'
                  : 'border-[#243044] bg-[#111722] text-slate-400'
              )}
            >
              {prefs.cursorBlink ? '已开启' : '已关闭'}
            </button>
          </Section>

          <Section title="预览">
            <div
              className="rounded-lg border border-[#1b2230] bg-[#0b0e14] px-3 py-2.5 text-slate-200"
              style={{
                fontFamily: `"${prefs.fontFamily}", Consolas, monospace`,
                fontSize: prefs.fontSize,
                lineHeight: prefs.lineHeight,
                fontWeight: prefs.fontWeight
              }}
            >
              <div>$ pnpm dev</div>
              <div className="text-emerald-300">✓ 0 error · 中文字形 ABCDEF 0123456789</div>
            </div>
          </Section>
        </div>

        <div className="flex items-center justify-between border-t border-[#1b2230] px-4 py-2.5">
          <button
            type="button"
            onClick={() => void setPrefs(DEFAULT_TERMINAL_PREFS)}
            className="rounded-md px-3 py-1.5 text-[12px] text-slate-500 hover:bg-[#131a26] hover:text-slate-300"
          >
            恢复默认
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#1b2536] px-4 py-1.5 text-[12.5px] text-slate-200 hover:bg-[#243149]"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
