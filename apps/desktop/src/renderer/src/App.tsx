import { useEffect, useState } from 'react'
import { DEFAULT_TERMINAL_PREFS } from '@awp/core'
import { useApp } from './store'
import { Sidebar } from './components/Sidebar'
import { TabBar } from './components/TabBar'
import { TerminalPane } from './components/TerminalPane'
import { WindowPane } from './components/WindowPane'
import { Inspector } from './components/Inspector'
import { AgentDoctor } from './components/AgentDoctor'
import { SettingsPanel } from './components/SettingsPanel'
import { HistoryView } from './components/HistoryView'
import { ActivityView } from './components/ActivityView'
import { ReviewView } from './components/ReviewView'
import { QuickDispatch } from './components/QuickDispatch'

function EmptyState() {
  const { workspaces, agents, addWorkspace } = useApp()
  const usable = agents.filter(
    (a) => a.available && (a.control === 'pty' || a.control === 'window')
  )

  return (
    <div className="absolute inset-0 grid place-items-center px-8">
      <div className="max-w-[460px] text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-[#3b82f6] to-[#8b5cf6] text-lg font-bold text-white">
          A
        </div>
        <h1 className="mb-1.5 text-[17px] font-medium text-slate-200">
          把本机所有编程 Agent 收进一个工作台
        </h1>
        <p className="mb-6 text-[12.5px] leading-relaxed text-slate-500">
          当前可用的 CLI Agent {usable.length} 个
          {usable.length > 0 ? `：${usable.map((a) => a.name).join(' · ')}` : '，请先安装'}
        </p>

        <div className="mb-6 space-y-2 text-left">
          {[
            '添加一个代码工作区（本地目录）',
            '在工作区上点 “+”，选择一个 Agent 新建会话',
            '终端即刻启动，输出会自动落盘，重启后可回放'
          ].map((text, index) => (
            <div key={text} className="flex items-center gap-3 rounded-lg border border-[#1b2230] bg-[#0e131b] px-3 py-2.5">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#1b2536] text-[10.5px] text-slate-400">
                {index + 1}
              </span>
              <span className="text-[12px] text-slate-400">{text}</span>
            </div>
          ))}
        </div>

        {workspaces.length === 0 && (
          <button
            type="button"
            onClick={() => void addWorkspace()}
            className="rounded-lg bg-[#2a4a7f] px-5 py-2 text-[12.5px] text-slate-100 transition-colors hover:bg-[#335a97]"
          >
            添加工作区
          </button>
        )}
      </div>
    </div>
  )
}

export default function App() {
  const {
    init,
    loaded,
    openIds,
    activeId,
    sessions,
    error,
    setError,
    applySessionsChanged,
    terminalPrefs,
    setTerminalPrefs,
    view
  } = useApp()
  const [doctor, setDoctor] = useState(false)
  const [settings, setSettings] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)

  useEffect(() => {
    void init()
  }, [init])

  // Ctrl+K 快速派发；Ctrl + = / - / 0 调整终端字号
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setQuickOpen(true)
        return
      }
      const size = terminalPrefs.fontSize
      if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        void setTerminalPrefs({ fontSize: Math.min(28, size + 1) })
      } else if (event.key === '-') {
        event.preventDefault()
        void setTerminalPrefs({ fontSize: Math.max(10, size - 1) })
      } else if (event.key === '0') {
        event.preventDefault()
        void setTerminalPrefs({ fontSize: DEFAULT_TERMINAL_PREFS.fontSize })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [terminalPrefs.fontSize, setTerminalPrefs])

  useEffect(() => {
    const off = window.awp.onSessionsChanged((event) => {
      void applySessionsChanged(event)
    })
    return off
  }, [applySessionsChanged])

  useEffect(() => {
    if (!error) return undefined
    const timer = setTimeout(() => setError(null), 7000)
    return () => clearTimeout(timer)
  }, [error, setError])

  const activeSession = sessions.find((s) => s.id === activeId) ?? null

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0b0e14]">
      <Sidebar onOpenDoctor={() => setDoctor(true)} onOpenSettings={() => setSettings(true)} />

      <main className="flex min-w-0 flex-1 flex-col">
        {/* 保持挂载、用 CSS 隐藏：切到历史/活动/审阅时不能卸载窗口面板，
            否则已嵌入的窗口会被还原成独立顶层窗口浮在桌面上 */}
        <div className={view === 'workspace' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <TabBar />
          <div className="relative min-h-0 flex-1">
            {openIds.map((id) => {
              const session = sessions.find((s) => s.id === id)
              if (!session) return null
              const visible = id === activeId && view === 'workspace'
              return session.mode === 'window' ? (
                <WindowPane key={id} session={session} visible={visible} />
              ) : (
                <TerminalPane key={id} session={session} visible={visible} />
              )
            })}
            {(!loaded || openIds.length === 0) && <EmptyState />}
          </div>
        </div>
        {view === 'history' && <HistoryView />}
        {view === 'activity' && <ActivityView />}
        {view === 'review' && <ReviewView />}
      </main>

      {view === 'workspace' && activeSession && <Inspector session={activeSession} />}

      {doctor && <AgentDoctor onClose={() => setDoctor(false)} />}
      {settings && <SettingsPanel onClose={() => setSettings(false)} />}
      {quickOpen && <QuickDispatch onClose={() => setQuickOpen(false)} />}

      {error && (
        <div className="fixed bottom-4 left-1/2 z-50 max-w-[640px] -translate-x-1/2 rounded-lg border border-[#5a2530] bg-[#2a1419] px-4 py-2.5 text-[12px] text-rose-200 shadow-xl">
          {error}
          <button
            type="button"
            onClick={() => setError(null)}
            className="ml-3 text-rose-400 hover:text-rose-200"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
}
