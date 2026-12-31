import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_TERMINAL_PREFS, shouldAutoOpenWizard } from '@awp/core'
import { useApp } from './store'
import { GlobalNavBar } from './components/GlobalNavBar'
import { Sidebar } from './components/Sidebar'
import { ToolsSidebar } from './components/ToolsSidebar'
import { ToolsOverview } from './components/ToolsOverview'
import { ToolsTabBar } from './components/ToolsTabBar'
import { TabBar } from './components/TabBar'
import { TerminalPane } from './components/TerminalPane'
import { WindowPane } from './components/WindowPane'
import { Inspector } from './components/Inspector'
import { ResizeHandle } from './components/ResizeHandle'
import { AgentDoctor } from './components/AgentDoctor'
import { SettingsPanel } from './components/SettingsPanel'
import { HistoryView } from './components/HistoryView'
import { ActivityView } from './components/ActivityView'
import { AgentView } from './components/AgentView/AgentView'
import { ReviewView } from './components/ReviewView'
import { QuickDispatch } from './components/QuickDispatch'
import { ConfirmDialog } from './components/ConfirmDialog'
import { FirstRunWizard } from './components/FirstRunWizard'
import { readOnboardingProgress } from './onboarding-storage'
import { applyTheme, watchSystemTheme } from './theme'

function EmptyState({ onStartGuide }: { onStartGuide: () => void }) {
  const { workspaces, agents, addWorkspace } = useApp()
  const usable = agents.filter(
    (a) => a.available && a.control === 'pty'
  )

  return (
    <div className="absolute inset-0 grid place-items-center px-8">
      <div className="max-w-[460px] text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-[var(--accent)] to-[var(--accent-violet)] text-lg font-bold text-white">
          A
        </div>
        <h1 className="mb-1.5 text-[17px] font-medium text-slate-200">
          把本机所有编程 Agent 收进一个工作台
        </h1>
        <p className="mb-6 text-[12.5px] leading-relaxed text-slate-500">
          当前可用的 CLI Agent {usable.length} 个
          {usable.length > 0
            ? `：${usable.map((a) => a.name).join(' · ')}`
            : '，点下面的「开始首次体验」，照着官方说明装一个'}
        </p>

        <div className="mb-6 space-y-2 text-left">
          {[
            '添加一个代码工作区（本地目录）',
            '在工作区上点 “+”，选择一个 Agent 新建会话',
            '终端即刻启动，输出会自动落盘，重启后可回放'
          ].map((text, index) => (
            <div key={text} className="flex items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--bg-button)] text-[10.5px] text-slate-400">
                {index + 1}
              </span>
              <span className="text-[12px] text-slate-400">{text}</span>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-center gap-2">
          {workspaces.length === 0 && (
            <button
              type="button"
              onClick={() => void addWorkspace()}
              className="rounded-lg bg-[var(--bg-primary)] px-5 py-2 text-[12.5px] text-white transition-colors hover:bg-[var(--bg-primary-hover)]"
            >
              添加工作区
            </button>
          )}
          <button
            type="button"
            onClick={onStartGuide}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-5 py-2 text-[12.5px] text-slate-300 transition-colors hover:border-[var(--border-strong)]"
          >
            开始首次体验
          </button>
        </div>
      </div>
    </div>
  )
}

const SIDEBAR_DEFAULT = 268
const INSPECTOR_DEFAULT = 292
const SIDEBAR_MIN = 180
const INSPECTOR_MIN = 200
const CENTER_MIN = 320
const HANDLE_WIDTH = 10
const LAYOUT_KEY = 'awp.layout'

type PaneLayout = { sidebar: number; inspector: number }

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function readLayout(): PaneLayout {
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY)
    if (!raw) return { sidebar: SIDEBAR_DEFAULT, inspector: INSPECTOR_DEFAULT }
    const parsed = JSON.parse(raw) as Partial<PaneLayout>
    return {
      sidebar: Number.isFinite(parsed.sidebar)
        ? Number(parsed.sidebar)
        : SIDEBAR_DEFAULT,
      inspector: Number.isFinite(parsed.inspector)
        ? Number(parsed.inspector)
        : INSPECTOR_DEFAULT
    }
  } catch {
    return { sidebar: SIDEBAR_DEFAULT, inspector: INSPECTOR_DEFAULT }
  }
}

export default function App() {
  const {
    init,
    loaded,
    archivePrivacy,
    shellTab,
    openIds,
    activeId,
    openToolIds,
    activeToolId,
    toolView,
    sessions,
    bridgeStatus,
    error,
    setError,
    applySessionsChanged,
    terminalPrefs,
    setTerminalPrefs,
    appearance,
    view,
    pendingConfirmation
  } = useApp()
  const [dismissedBridge, setDismissedBridge] = useState<typeof bridgeStatus>(null)
  const bridgeWarning = bridgeStatus?.status === 'unavailable' && bridgeStatus !== dismissedBridge
    ? bridgeStatus.message
    : null
  const [doctor, setDoctor] = useState(false)
  const [settings, setSettings] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [layout, setLayout] = useState<PaneLayout>(readLayout)

  // 应用内浮层（设置面板 / 体检 / 首次向导 / 快速派发 / 二次确认）打开时，
  // 通知主进程把被接管的第三方窗口降级：否则第三方 GUI 窗口会盖住工作台自己的界面。
  const appOverlayOpen =
    settings || doctor || wizardOpen || quickOpen || pendingConfirmation !== null
  useEffect(() => {
    void window.awp.embed.setAppOverlay(appOverlayOpen)
  }, [appOverlayOpen])

  // 宽度变化持久化；拖动过程中会频繁写入，用 localStorage 足够轻量
  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
    } catch {
      /* 存储不可用时忽略，布局仅本次会话有效 */
    }
  }, [layout])

  // 窗口本身缩小时，保证中间区仍有 CENTER_MIN，避免侧栏把内容区挤没。
  // 空间不足时按两侧栏「超出最小值的部分」等比回收，而不是只压一侧。
  useEffect(() => {
    const reflow = (): void => {
      const available = window.innerWidth - 2 * HANDLE_WIDTH
      const maxTotal = available - CENTER_MIN
      setLayout((prev) => {
        let sidebar = Math.max(SIDEBAR_MIN, prev.sidebar)
        let inspector = Math.max(INSPECTOR_MIN, prev.inspector)
        const total = sidebar + inspector
        if (total > maxTotal) {
          const excess = total - maxTotal
          const reducibleSidebar = sidebar - SIDEBAR_MIN
          const reducibleInspector = inspector - INSPECTOR_MIN
          const reducibleTotal = reducibleSidebar + reducibleInspector
          if (reducibleTotal > 0) {
            sidebar = Math.round(SIDEBAR_MIN + reducibleSidebar - (excess * reducibleSidebar) / reducibleTotal)
            inspector = Math.round(INSPECTOR_MIN + reducibleInspector - (excess * reducibleInspector) / reducibleTotal)
            // 四舍五入可能多留 1px，从较宽的一侧补扣，确保中间区不被吃掉
            const diff = sidebar + inspector - maxTotal
            if (diff > 0) {
              if (sidebar >= inspector) sidebar = Math.max(SIDEBAR_MIN, sidebar - diff)
              else inspector = Math.max(INSPECTOR_MIN, inspector - diff)
            }
          }
        }
        return sidebar === prev.sidebar && inspector === prev.inspector
          ? prev
          : { sidebar, inspector }
      })
    }
    window.addEventListener('resize', reflow)
    reflow()
    return () => window.removeEventListener('resize', reflow)
  }, [])

  const resizeSidebar = useCallback((delta: number) => {
    setLayout((prev) => {
      const max = window.innerWidth - 2 * HANDLE_WIDTH - prev.inspector - CENTER_MIN
      const sidebar = clamp(prev.sidebar + delta, SIDEBAR_MIN, max)
      return sidebar === prev.sidebar ? prev : { ...prev, sidebar }
    })
  }, [])

  const resizeInspector = useCallback((delta: number) => {
    setLayout((prev) => {
      // 右侧栏向左边界拖动时 delta < 0，栏宽应变大，故取反
      const max = window.innerWidth - 2 * HANDLE_WIDTH - prev.sidebar - CENTER_MIN
      const inspector = clamp(prev.inspector - delta, INSPECTOR_MIN, max)
      return inspector === prev.inspector ? prev : { ...prev, inspector }
    })
  }, [])

  useEffect(() => {
    void init()
  }, [init])

  // 仅在初始化后检查一次。设置页改选不会重新触发自动弹窗。
  useEffect(() => {
    if (!loaded) return
    const privacy = useApp.getState().archivePrivacy
    if (privacy && shouldAutoOpenWizard(readOnboardingProgress(privacy))) setWizardOpen(true)
  }, [loaded])

  // 「跟随系统」时实时响应系统深浅色切换
  useEffect(() => {
    if (appearance !== 'system') return undefined
    return watchSystemTheme(() => {
      const theme = applyTheme('system')
      useApp.getState().setResolvedTheme(theme)
    })
  }, [appearance])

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

  // 等待状态变化：只刷新受影响的会话，不做全量拉取
  useEffect(() => {
    const off = window.awp.onSessionWaiting((event) => {
      void useApp.getState().refreshSessions()
      void event
    })
    return off
  }, [])

  // 通知点击：根据会话类型切到「项目」或「GUI 工具」板块并打开对应 Tab
  useEffect(() => {
    const off = window.awp.onNotification((event) => {
      useApp.getState().openSession(event.sessionId)
    })
    return off
  }, [])

  useEffect(() => {
    if (!error) return undefined
    const timer = setTimeout(() => setError(null), 7000)
    return () => clearTimeout(timer)
  }, [error, setError])

  const activeSession = sessions.find((s) => s.id === activeId) ?? null

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-app)]">
      <GlobalNavBar
        onOpenDoctor={() => setDoctor(true)}
        onOpenSettings={() => setSettings(true)}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* 板块 1：项目（CLI 工作台）—— 使用 CSS hidden 保持挂载 */}
        <div
          className={
            shellTab === 'projects'
              ? 'flex min-h-0 min-w-0 flex-1 overflow-hidden'
              : 'hidden'
          }
        >
          <Sidebar width={layout.sidebar} />
          <ResizeHandle onResize={resizeSidebar} label="调整左侧栏宽度" />

          <main className="flex min-w-0 flex-1 flex-col">
            <div className={view === 'workspace' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
              <TabBar />
              <div className="relative min-h-0 flex-1">
                {openIds.map((id) => {
                  const session = sessions.find((s) => s.id === id)
                  if (!session || session.mode === 'window') return null
                  const visible = shellTab === 'projects' && id === activeId && view === 'workspace'
                  return <TerminalPane key={id} session={session} visible={visible} />
                })}
                {(!loaded || openIds.length === 0) && (
                  <EmptyState onStartGuide={() => setWizardOpen(true)} />
                )}
              </div>
            </div>
            {view === 'history' && <HistoryView />}
            {view === 'activity' && <ActivityView />}
            {view === 'review' && <ReviewView />}
          </main>

          {view === 'workspace' && activeSession && activeSession.mode !== 'window' && (
            <>
              <ResizeHandle onResize={resizeInspector} label="调整右侧栏宽度" />
              <Inspector session={activeSession} width={layout.inspector} />
            </>
          )}
        </div>

        {/* 板块 2：GUI 工具（独立工具箱）—— 使用 CSS hidden 保持挂载，避免嵌入窗口脱落 */}
        <div
          className={
            shellTab === 'tools'
              ? 'flex min-h-0 min-w-0 flex-1 overflow-hidden'
              : 'hidden'
          }
        >
          <ToolsSidebar width={layout.sidebar} />
          <ResizeHandle onResize={resizeSidebar} label="调整左侧栏宽度" />

          <main className="flex min-w-0 flex-1 flex-col">
            <ToolsTabBar />
            <div className="relative min-h-0 flex-1">
              {toolView === 'overview' && <ToolsOverview />}
              {toolView === 'history' && <HistoryView />}
              {openToolIds.map((id) => {
                const session = sessions.find((s) => s.id === id)
                if (!session || session.mode !== 'window') return null
                const visible =
                  shellTab === 'tools' && toolView === 'window' && id === activeToolId
                return <WindowPane key={id} session={session} visible={visible} />
              })}
            </div>
          </main>
        </div>

        {/* 板块 3：本产品原生 Agent（基于 pi-coding-agent 内核，BYOK 纯本地） */}
        <div
          className={
            shellTab === 'agent'
              ? 'flex min-h-0 min-w-0 flex-1 overflow-hidden'
              : 'hidden'
          }
        >
          <AgentView />
        </div>
      </div>

      {doctor && <AgentDoctor onClose={() => setDoctor(false)} />}
      {wizardOpen && archivePrivacy && (
        <FirstRunWizard privacy={archivePrivacy} onClose={() => setWizardOpen(false)} />
      )}
      {settings && <SettingsPanel onClose={() => setSettings(false)} />}
      {quickOpen && <QuickDispatch onClose={() => setQuickOpen(false)} />}
      <ConfirmDialog />

      {(error || bridgeWarning) && (
        <div className="fixed bottom-4 left-1/2 z-50 max-w-[640px] -translate-x-1/2 rounded-lg border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-4 py-2.5 text-[12px] text-rose-200 shadow-xl">
          {error || bridgeWarning}
          <button
            type="button"
            onClick={() => error ? setError(null) : setDismissedBridge(bridgeStatus)}
            className="ml-3 text-rose-400 hover:text-rose-200"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
}
