import { useState } from 'react'
import type { InstallGuideView } from '@awp/registry'
import { copyText } from '../clipboard'

const KIND_LABEL: Record<InstallGuideView['kind'], string> = {
  cli: 'CLI',
  gui: '桌面应用',
  extension: 'IDE 插件'
}

/**
 * 一条安装指引卡片：官方安装页链接 + 可复制的安装命令。
 *
 * 只展示、不代劳：本应用不会自动下载、也不会自动执行任何第三方软件，
 * 链接由用户自己点开，命令由用户自己复制到终端里跑。
 *
 * 首次运行向导与 Agent 体检页共用这一个组件，避免同一份指引两处维护。
 */
export function InstallGuideCard({ view }: { view: InstallGuideView }) {
  const [copied, setCopied] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const copy = async (command: string): Promise<void> => {
    const ok = await copyText(command)
    setCopied(ok ? command : null)
    setFailed(!ok)
  }

  return (
    <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] p-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='text-[12.5px] text-slate-200'>{view.agentName}</span>
        <span className='rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10px] text-slate-500'>
          {KIND_LABEL[view.kind]}
        </span>
        {view.verified ? (
          <span className='rounded bg-[var(--bg-success)] px-1.5 py-0.5 text-[10px] text-emerald-300'>
            已核对官方文档{view.verifiedAt ? ` · ${view.verifiedAt}` : ''}
          </span>
        ) : (
          <span className='rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300'>
            未验证
          </span>
        )}
      </div>

      <div className='mt-1.5 text-[11.5px]'>
        {view.officialUrl ? (
          <a
            href={view.officialUrl}
            target='_blank'
            rel='noreferrer'
            className='inline-flex items-center gap-1 text-sky-400 hover:underline'
          >
            {view.officialUrlLabel ?? '官方安装说明'} ↗
          </a>
        ) : (
          <span className='text-slate-500'>
            没能确认官方安装页，请自行到厂商官网查找安装方式。
          </span>
        )}
      </div>

      {view.commands.length > 0 && (
        <div className='mt-2 space-y-1.5'>
          {view.commands.map((command) => (
            <div key={command.command} className='flex items-start gap-2'>
              <code className='min-w-0 flex-1 overflow-x-auto rounded bg-[var(--bg-inset)] px-2 py-1.5 font-mono text-[11px] text-slate-300'>
                {command.command}
              </code>
              <button
                type='button'
                onClick={() => void copy(command.command)}
                className='shrink-0 rounded-md bg-[var(--bg-button)] px-2 py-1.5 text-[11px] text-slate-200 hover:bg-[var(--bg-button-hover)]'
              >
                {copied === command.command ? '已复制' : '复制'}
              </button>
            </div>
          ))}
          <div className='text-[10.5px] text-slate-600'>{view.commands[0].label}</div>
        </div>
      )}

      {failed && (
        <div className='mt-1.5 text-[10.5px] text-rose-300'>
          复制失败，请手动选中上面的命令复制。
        </div>
      )}

      {view.notes && (
        <div className='mt-2 text-[11px] leading-relaxed text-slate-500'>{view.notes}</div>
      )}
    </div>
  )
}

/** 一组安装指引（体检页与向导共用） */
export function InstallGuideList({ views }: { views: InstallGuideView[] }) {
  return (
    <div className='space-y-2.5'>
      {views.map((view) => (
        <InstallGuideCard key={view.agentId} view={view} />
      ))}
    </div>
  )
}
