import { buildInstallGuideViews } from '@awp/registry'
import { cn } from '@awp/ui'
import { useApp } from '../store'
import { InstallGuideList } from './InstallGuideCard'

const KIND_LABEL: Record<string, string> = {
  cli: 'CLI',
  gui: '桌面应用',
  extension: 'IDE 插件'
}

const CONTROL_LABEL: Record<string, string> = {
  pty: '内嵌终端',
  window: '窗口托管',
  readonly: '只读归档'
}

export function AgentDoctor({ onClose }: { onClose: () => void }) {
  const { agents, refreshAgents } = useApp()
  // 只对「还没装」的 Agent 给安装办法：体检页不只探测，还要告诉人怎么装
  const guideViews = buildInstallGuideViews(agents)

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-[760px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
          <div>
            <div className="text-[13px] font-medium text-slate-200">Agent 体检</div>
            <div className="text-[11px] text-slate-500">
              探测本机已安装的 Agent 及其可用能力
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshAgents()}
              className="rounded-md bg-[var(--bg-button)] px-3 py-1.5 text-[12px] text-slate-200 hover:bg-[var(--bg-button-hover)]"
            >
              重新探测
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-2 py-1.5 text-[13px] text-slate-500 hover:bg-[var(--border-default)] hover:text-slate-200"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="p-3">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="text-[10.5px] uppercase tracking-wide text-slate-600">
                  <th className="px-2 py-1.5 font-normal">Agent</th>
                  <th className="px-2 py-1.5 font-normal">形态</th>
                  <th className="px-2 py-1.5 font-normal">接入方式</th>
                  <th className="px-2 py-1.5 font-normal">状态</th>
                  <th className="px-2 py-1.5 font-normal">路径 / 版本</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((agent) => (
                  <tr key={agent.id} className="border-t border-[var(--border-subtle)]">
                    <td className="px-2 py-2 text-slate-200">{agent.name}</td>
                    <td className="px-2 py-2 text-slate-400">{KIND_LABEL[agent.kind]}</td>
                    <td className="px-2 py-2 text-slate-400">{CONTROL_LABEL[agent.control]}</td>
                    <td className="px-2 py-2">
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10.5px]',
                          agent.available
                            ? 'bg-[var(--bg-success)] text-emerald-300'
                            : 'bg-[var(--bg-muted)] text-slate-500'
                        )}
                      >
                        {agent.available ? '可用' : '未安装'}
                      </span>
                      {agent.msix ? (
                        <span
                          className="ml-1 rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10.5px] text-slate-400"
                          title="Microsoft Store / MSIX 包应用：真实可执行文件在受保护包目录，按包形态启动"
                        >
                          包应用
                        </span>
                      ) : null}
                    </td>
                    <td className="max-w-[320px] px-2 py-2">
                      <div
                        className="truncate font-mono text-[10.5px] text-slate-500"
                        title={agent.resolvedPath ?? ''}
                      >
                        {agent.resolvedPath ?? '—'}
                      </div>
                      {agent.resolvedVersion ? (
                        <div className="truncate text-[10.5px] text-slate-500">
                          版本 {agent.resolvedVersion}
                        </div>
                      ) : null}
                      {agent.note ? (
                        <div className="mt-0.5 whitespace-normal break-words text-[10.5px] leading-snug text-slate-600">
                          {agent.note}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {guideViews.length > 0 && (
            <div className="border-t border-[var(--border-default)] p-3">
              <div className="mb-1 text-[12px] text-slate-300">还没装的，怎么装？</div>
              <div className="mb-2 text-[11px] leading-relaxed text-slate-500">
                本应用不会自动下载、也不会自动执行任何第三方软件。下面给的是官方安装页链接与官方命令，
                请自己看过官方说明，再复制到终端里执行。
              </div>
              <InstallGuideList views={guideViews} />
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-[var(--border-default)] px-4 py-2 text-[11px] text-slate-600">
          GUI 应用（WorkBuddy / Qoder / deepseekHarness）已支持窗口托管：默认显示 DWM 缩略图（只读预览），可在窗口卡片上手动切换「嵌入窗口」直接操作原窗口（实验功能，失败会自动回退到缩略图）。CLI Agent 走内嵌终端。
        </div>
      </div>
    </div>
  )
}
