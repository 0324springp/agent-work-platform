import { useEffect, useMemo, useState } from 'react'
import { cn } from '@awp/ui'
import { useApp } from '../store'

export function QuickDispatch({ onClose }: { onClose: () => void }) {
  const { agents, workspaces, sessions, activeId, dispatchSession } = useApp()
  const activeSession = sessions.find((session) => session.id === activeId)
  const usableAgents = useMemo(
    () => agents.filter((agent) => agent.available && agent.control === 'pty'),
    [agents]
  )
  const [workspaceId, setWorkspaceId] = useState(
    activeSession?.workspaceId ?? workspaces[0]?.id ?? ''
  )
  const [agentId, setAgentId] = useState(usableAgents[0]?.id ?? '')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!workspaces.some((workspace) => workspace.id === workspaceId)) {
      setWorkspaceId(activeSession?.workspaceId ?? workspaces[0]?.id ?? '')
    }
  }, [activeSession?.workspaceId, workspaceId, workspaces])

  useEffect(() => {
    if (!usableAgents.some((agent) => agent.id === agentId)) {
      setAgentId(usableAgents[0]?.id ?? '')
    }
  }, [agentId, usableAgents])

  const submit = async (): Promise<void> => {
    if (!workspaceId || !agentId || busy) return
    setBusy(true)
    await dispatchSession(agentId, workspaceId, prompt)
    setBusy(false)
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-start justify-center bg-black/50 pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="w-[560px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-2xl"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
          <div>
            <div className="text-[13px] font-medium text-slate-200">快速派发</div>
            <div className="text-[11px] text-slate-500">
              新建会话并把 prompt 发送给 Agent
            </div>
          </div>
          <kbd className="rounded border border-[var(--border-kbd)] px-1.5 py-0.5 text-[10px] text-slate-500">
            Esc
          </kbd>
        </div>

        {workspaces.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12px] text-slate-500">
            还没有工作区，请先在左栏添加一个代码目录。
          </div>
        ) : (
          <div className="space-y-3 px-4 py-3">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-[10.5px] uppercase tracking-wide text-slate-600">
                  工作区
                </span>
                <select
                  value={workspaceId}
                  onChange={(event) => setWorkspaceId(event.target.value)}
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 py-1.5 text-[12px] text-slate-200 outline-none focus:border-[var(--accent)]"
                >
                  {workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[10.5px] uppercase tracking-wide text-slate-600">
                  Agent
                </span>
                <select
                  value={agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 py-1.5 text-[12px] text-slate-200 outline-none focus:border-[var(--accent)]"
                >
                  {usableAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                      {agent.resolvedVersion ? ` · ${agent.resolvedVersion}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block">
              <span className="mb-1 block text-[10.5px] uppercase tracking-wide text-slate-600">
                Prompt（可选）
              </span>
              <textarea
                autoFocus
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                rows={4}
                placeholder="例如：阅读这个仓库，列出三个最需要补测试的模块"
                className="w-full resize-none rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2.5 py-2 text-[12.5px] leading-relaxed text-slate-200 outline-none placeholder:text-slate-600 focus:border-[var(--accent)]"
              />
            </label>

            <div className="flex items-center justify-between">
              <span className="text-[10.5px] text-slate-600">
                输入内容会在终端启动后自动发送；留空则只创建会话
              </span>
              <button
                type="button"
                disabled={!agentId || busy}
                onClick={() => void submit()}
                className={cn(
                  'rounded-md px-3 py-1.5 text-[12px] transition-colors',
                  agentId && !busy
                    ? 'bg-[var(--bg-primary)] text-white hover:bg-[var(--bg-primary-hover)]'
                    : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                )}
              >
                {busy ? '派发中…' : '派发 (Ctrl+Enter)'}
              </button>
            </div>

            {usableAgents.length === 0 && (
              <div className="rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-2.5 py-2 text-[11.5px] text-rose-200">
                没有可用的 CLI Agent，请先在「Agent 体检」里确认安装状态。
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
