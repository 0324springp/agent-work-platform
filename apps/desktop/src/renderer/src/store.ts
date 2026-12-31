import { create } from 'zustand'
import {
  DEFAULT_APPEARANCE,
  DEFAULT_GATE_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  DEFAULT_TERMINAL_PREFS,
  decodeConfirmRequired,
  type AgentRuntime,
  type AppInfo,
  type ArchivePrivacy,
  type BridgeStatusEvent,
  type ConfirmRequestPayload,
  type GateSettings,
  type AppearanceMode,
  type NotificationPrefs,
  type SessionRecord,
  type SessionsChangedEvent,
  type TerminalPrefs,
  type UpdateState,
  type WorkspaceRecord
} from '@awp/core'
import { applyTheme, type ResolvedTheme } from './theme'
import { loadArchivePrivacy, syncPrivacyProgress } from './onboarding-storage'

export type ShellTab = 'projects' | 'tools' | 'agent'
export type AppView = 'workspace' | 'history' | 'activity' | 'review'
export type ToolView = 'overview' | 'window' | 'history'

const SHELL_TAB_KEY = 'awp.shellTab'

function readShellTab(): ShellTab {
  try {
    const saved = window.localStorage.getItem(SHELL_TAB_KEY)
    if (saved === 'tools' || saved === 'agent') return saved
    return 'projects'
  } catch {
    return 'projects'
  }
}

interface AppState {
  shellTab: ShellTab
  agents: AgentRuntime[]
  workspaces: WorkspaceRecord[]
  sessions: SessionRecord[]
  openIds: string[]
  activeId: string | null
  view: AppView
  openToolIds: string[]
  activeToolId: string | null
  toolView: ToolView
  /** 历史视图要定位到的会话（归档会话 id） */
  historyTarget: string | null
  terminalPrefs: TerminalPrefs
  appearance: AppearanceMode
  resolvedTheme: ResolvedTheme
  launchAtLogin: boolean
  notificationPrefs: NotificationPrefs
  /** 自动更新状态（主进程推送） */
  updateState: UpdateState | null
  /** 主进程返回的应用信息（版本号与运行环境） */
  appInfo: AppInfo | null
  bridgeStatus: BridgeStatusEvent | null
  /** 能力闸门开关（当前生效值） */
  gateSettings: GateSettings
  /** null 表示主进程还未返回偏好，不能用猜测的默认值覆盖旧选择。 */
  archivePrivacy: ArchivePrivacy | null
  archiveSaving: boolean
  /** 诊断包路径（导出后回显） */
  diagnosticsPath: string | null
  /** 待用户确认的破坏性操作 */
  pendingConfirmation: ConfirmRequestPayload | null
  loaded: boolean
  error: string | null

  init: () => Promise<void>
  setShellTab: (tab: ShellTab) => void
  setView: (view: AppView) => void
  setToolView: (view: ToolView) => void
  openToolSession: (id: string) => void
  closeToolTab: (id: string) => void
  setActiveTool: (id: string) => void
  openOrLaunchTool: (agentId: string, autoStart?: boolean) => Promise<void>
  /** 跳到历史视图并定位到某条归档会话 */
  openHistory: (archiveSessionId: string) => void
  clearHistoryTarget: () => void
  /** 派发一次会话；返回是否成功拉起（首次运行向导据此决定能不能进下一步） */
  dispatchSession: (agentId: string, workspaceId: string, prompt: string) => Promise<boolean>
  refreshAgents: () => Promise<void>
  refreshSessions: () => Promise<void>
  applySessionsChanged: (event: SessionsChangedEvent) => Promise<void>
  addWorkspace: () => Promise<void>
  addWorkspaceByPath: (path: string) => Promise<void>
  removeWorkspace: (id: string) => Promise<void>
  revealWorkspace: (id: string) => Promise<void>
  createSession: (agentId: string, workspaceId: string | null) => Promise<void>
  openSession: (id: string) => void
  closeTab: (id: string) => void
  setActive: (id: string) => void
  stopSession: (id: string) => Promise<void>
  restartSession: (id: string, cols: number, rows: number) => Promise<void>
  relaunchSession: (id: string) => Promise<void>
  removeSession: (id: string) => Promise<void>
  renameSession: (id: string, title: string) => Promise<void>
  focusWindow: (id: string) => Promise<boolean>
  setTerminalPrefs: (patch: Partial<TerminalPrefs>) => Promise<void>
  setAppearance: (mode: AppearanceMode) => Promise<void>
  setResolvedTheme: (theme: ResolvedTheme) => void
  setLaunchAtLogin: (enabled: boolean) => Promise<void>
  setNotificationPrefs: (patch: Partial<NotificationPrefs>) => Promise<void>
  setAutoUpdateEnabled: (enabled: boolean) => Promise<void>
  checkForUpdate: () => Promise<void>
  setError: (message: string | null) => void
  refreshGateSettings: () => Promise<void>
  setGateSettings: (patch: Partial<GateSettings>) => Promise<void>
  /** P2-6：记录归档开关选择；false 时主进程会清空已导入的归档数据 */
  setArchiveEnabled: (enabled: boolean) => Promise<boolean>
  exportDiagnostics: () => Promise<void>
  revealDiagnostics: () => Promise<void>
  settleConfirmation: (approved: boolean) => void
}

/** 当前版本号：优先 app.info()，读取失败时回退到自动更新状态里的版本 */
export function resolveAppVersion(
  appInfo: AppInfo | null,
  updateState: UpdateState | null
): string | null {
  if (appInfo?.version) return appInfo.version
  const fallback = updateState?.currentVersion
  return fallback && fallback !== '0.0.0' ? fallback : null
}

function lastActive(openIds: string[], removed: string, activeId: string | null): string | null {
  const remaining = openIds.filter((id) => id !== removed)
  if (activeId !== removed) return activeId
  return remaining.length > 0 ? (remaining[remaining.length - 1] ?? null) : null
}

/** 主进程推送的自动更新状态订阅（只订一次） */
let unsubscribeUpdate: (() => void) | null = null

/** 等待用户确认破坏性操作的回调（模块级，不进响应式状态） */
let confirmResolver: ((approved: boolean) => void) | null = null

/** 正在拉起的 GUI 工具 agentId 集合，防止快速双击触发重复启动 */
const launchingTools = new Set<string>()

export const useApp = create<AppState>((set, get) => ({
  shellTab: readShellTab(),
  agents: [],
  workspaces: [],
  sessions: [],
  openIds: [],
  activeId: null,
  view: 'workspace',
  openToolIds: [],
  activeToolId: null,
  toolView: 'overview',
  historyTarget: null,
  terminalPrefs: DEFAULT_TERMINAL_PREFS,
  appearance: DEFAULT_APPEARANCE,
  resolvedTheme: 'dark',
  launchAtLogin: false,
  notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
  updateState: null,
  appInfo: null,
  bridgeStatus: null,
  gateSettings: { ...DEFAULT_GATE_SETTINGS },
  archivePrivacy: null,
  archiveSaving: false,
  diagnosticsPath: null,
  pendingConfirmation: null,
  loaded: false,
  error: null,

  init: async () => {
    try {
      const archivePrivacy = await loadArchivePrivacy(window.awp.settings)
      set({ archivePrivacy })
      // 主进程随时可能推送更新状态（发现新版本 / 下载完成 / 检查失败）
      if (!unsubscribeUpdate) {
        unsubscribeUpdate = window.awp.onUpdate((state) => set({ updateState: state }))
        // 接管遗留窗口可能在 renderer 加载前就已握手。先订阅，较晚返回的快照不覆盖新事件。
        window.awp.onEmbedHint(({ bridge }) => {
          if (bridge) set({ bridgeStatus: bridge })
        })
      }
      const [
        agents,
        workspaces,
        sessions,
        terminalPrefs,
        appearance,
        launchAtLogin,
        notificationPrefs,
        updateState,
        appInfo
      ] = await Promise.all([
        window.awp.agents.list(),
        window.awp.workspaces.list(),
        window.awp.sessions.list(),
        window.awp.settings.getTerminal(),
        window.awp.settings.getAppearance(),
        window.awp.settings.getLaunchAtLogin(),
        window.awp.settings.getNotifications(),
        window.awp.settings.getAutoUpdate(),
        // 版本信息读取失败不应拖垮整个初始化，但保留错误提示
        window.awp.app.info().catch((error) => {
          set({ error: String(error) })
          return null
        })
      ])
      const gateSettings = await window.awp.security.getSettings()
      const runningCli = sessions.find(
        (s) => s.mode !== 'window' && (s.status === 'running' || s.status === 'waiting')
      )
      const runningGui = sessions.filter(
        (s) => s.mode === 'window' && s.status === 'running'
      )
      set({
        agents,
        workspaces,
        sessions,
        terminalPrefs,
        appearance,
        resolvedTheme: applyTheme(appearance),
        launchAtLogin,
        notificationPrefs,
        updateState,
        appInfo,
        // 快照晚于实时握手事件返回时，保留较新的桥接状态
        bridgeStatus: get().bridgeStatus ?? appInfo?.bridge ?? null,
        gateSettings,
        loaded: true,
        openIds: runningCli ? [runningCli.id] : [],
        activeId: runningCli?.id ?? null,
        openToolIds: runningGui.map((s) => s.id),
        activeToolId: runningGui[0]?.id ?? null,
        toolView: 'overview'
      })
    } catch (error) {
      set({ error: String(error), loaded: true })
    }
  },

  setShellTab: (tab) => {
    try {
      window.localStorage.setItem(SHELL_TAB_KEY, tab)
    } catch {
      /* 存储不可用时仅本次生效 */
    }
    set({ shellTab: tab })
  },

  setView: (view) => set({ view }),

  setToolView: (toolView) => set({ toolView }),

  openToolSession: (id) => {
    set((state) => ({
      shellTab: 'tools',
      toolView: 'window',
      openToolIds: state.openToolIds.includes(id) ? state.openToolIds : [...state.openToolIds, id],
      activeToolId: id
    }))
  },

  closeToolTab: (id) => {
    set((state) => {
      const nextOpen = state.openToolIds.filter((sid) => sid !== id)
      const nextActive = lastActive(state.openToolIds, id, state.activeToolId)
      return {
        openToolIds: nextOpen,
        activeToolId: nextActive,
        toolView: nextActive ? state.toolView : 'overview'
      }
    })
  },

  setActiveTool: (id) => set({ activeToolId: id, toolView: 'window' }),

  openOrLaunchTool: async (agentId, autoStart = true) => {
    if (autoStart && launchingTools.has(agentId)) return
    if (autoStart) launchingTools.add(agentId)
    try {
      const existingList = get().sessions.filter((s) => s.mode === 'window' && s.agentId === agentId)
      let session = existingList.find((s) => s.status === 'running') ?? existingList[0] ?? null
      if (!session) {
        session = await window.awp.sessions.create({ agentId, workspaceId: null })
        set((state) => ({
          sessions: [session!, ...state.sessions]
        }))
      }
      set((state) => ({
        shellTab: 'tools',
        toolView: 'window',
        openToolIds: state.openToolIds.includes(session!.id)
          ? state.openToolIds
          : [...state.openToolIds, session!.id],
        activeToolId: session!.id
      }))
      if (autoStart && session.status !== 'running') {
        await window.awp.sessions.start({
          sessionId: session.id,
          cols: 100,
          rows: 30
        })
      }
      await get().refreshSessions()
    } catch (error) {
      set({ error: String(error) })
    } finally {
      if (autoStart) launchingTools.delete(agentId)
    }
  },

  openHistory: (archiveSessionId) =>
    set({ view: 'history', historyTarget: archiveSessionId }),

  clearHistoryTarget: () => set({ historyTarget: null }),

  dispatchSession: async (agentId, workspaceId, prompt) => {
    try {
      const text = prompt.trim()
      const session = await window.awp.sessions.create({
        agentId,
        workspaceId,
        title: text ? text.slice(0, 40) : undefined
      })
      // 先拉起进程再开标签页：保证 initialInput 只写一次，且终端挂载时已有回放数据
      await window.awp.sessions.start({
        sessionId: session.id,
        cols: 120,
        rows: 32,
        initialInput: text || undefined
      })
      set((state) => ({
        view: 'workspace',
        sessions: [session, ...state.sessions],
        openIds: state.openIds.includes(session.id) ? state.openIds : [...state.openIds, session.id],
        activeId: session.id
      }))
      await get().refreshSessions()
      return true
    } catch (error) {
      set({ error: String(error) })
      return false
    }
  },

  refreshAgents: async () => {
    const agents = await window.awp.agents.refresh()
    set({ agents })
  },

  refreshSessions: async () => {
    const sessions = await window.awp.sessions.list()
    set({ sessions })
  },

  applySessionsChanged: async (event) => {
    if (event.removedId) {
      const removed = event.removedId
      set((state) => {
        const nextOpenToolIds = state.openToolIds.filter((id) => id !== removed)
        const nextActiveToolId = lastActive(state.openToolIds, removed, state.activeToolId)
        return {
          sessions: state.sessions.filter((session) => session.id !== removed),
          openIds: state.openIds.filter((id) => id !== removed),
          activeId: lastActive(state.openIds, removed, state.activeId),
          openToolIds: nextOpenToolIds,
          activeToolId: nextActiveToolId,
          toolView: nextActiveToolId ? state.toolView : 'overview'
        }
      })
      return
    }

    if (event.sessionId) {
      const session = await window.awp.sessions.get(event.sessionId)
      if (!session) {
        await get().refreshSessions()
        return
      }
      set((state) => {
        const exists = state.sessions.some((item) => item.id === session.id)
        return {
          sessions: exists
            ? state.sessions.map((item) => (item.id === session.id ? session : item))
            : [session, ...state.sessions]
        }
      })
      return
    }

    await get().refreshSessions()
  },

  addWorkspace: async () => {
    try {
      const created = await window.awp.workspaces.pick()
      if (!created) return
      const workspaces = await window.awp.workspaces.list()
      set({ workspaces })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  addWorkspaceByPath: async (path) => {
    await window.awp.workspaces.create({ path })
    set({ workspaces: await window.awp.workspaces.list() })
  },

  removeWorkspace: async (id) => {
    await runConfirmed(() => window.awp.workspaces.remove(id))
    const [workspaces, sessions] = await Promise.all([
      window.awp.workspaces.list(),
      window.awp.sessions.list()
    ])
    const sessionIds = new Set(sessions.map((s) => s.id))
    set((state) => ({
      workspaces,
      sessions,
      openIds: state.openIds.filter((sid) => sessionIds.has(sid))
    }))
  },

  revealWorkspace: async (id) => {
    await window.awp.workspaces.reveal(id)
  },

  createSession: async (agentId, workspaceId) => {
    try {
      const session = await window.awp.sessions.create({ agentId, workspaceId })
      if (session.mode === 'window') {
        set((state) => ({
          shellTab: 'tools',
          toolView: 'window',
          sessions: [session, ...state.sessions],
          openToolIds: state.openToolIds.includes(session.id)
            ? state.openToolIds
            : [...state.openToolIds, session.id],
          activeToolId: session.id
        }))
      } else {
        set((state) => ({
          shellTab: 'projects',
          view: 'workspace',
          sessions: [session, ...state.sessions],
          openIds: state.openIds.includes(session.id) ? state.openIds : [...state.openIds, session.id],
          activeId: session.id
        }))
      }
      await get().refreshSessions()
    } catch (error) {
      set({ error: String(error) })
    }
  },

  openSession: (id) => {
    const target = get().sessions.find((s) => s.id === id)
    if (target?.mode === 'window') {
      get().openToolSession(id)
      return
    }
    set((state) => ({
      shellTab: 'projects',
      view: 'workspace',
      openIds: state.openIds.includes(id) ? state.openIds : [...state.openIds, id],
      activeId: id
    }))
  },

  closeTab: (id) => {
    set((state) => ({
      openIds: state.openIds.filter((sid) => sid !== id),
      activeId: lastActive(state.openIds, id, state.activeId)
    }))
  },

  setActive: (id) => set({ activeId: id }),

  stopSession: async (id) => {
    await runConfirmed(() => window.awp.sessions.stop(id))
    await get().refreshSessions()
  },

  restartSession: async (id, cols, rows) => {
    await window.awp.sessions.restart({ sessionId: id, cols, rows })
    await get().refreshSessions()
  },

  /** 强制结束应用并用 Agent 声明的参数重新启动（应用嵌入修复参数） */
  relaunchSession: async (id) => {
    await window.awp.sessions.relaunch(id)
    await get().refreshSessions()
  },

  removeSession: async (id) => {
    await runConfirmed(() => window.awp.sessions.remove(id))
    const sessions = get().sessions.filter((s) => s.id !== id)
    set((state) => {
      const nextOpenToolIds = state.openToolIds.filter((sid) => sid !== id)
      const nextActiveToolId = lastActive(state.openToolIds, id, state.activeToolId)
      return {
        sessions,
        openIds: state.openIds.filter((sid) => sid !== id),
        activeId: lastActive(state.openIds, id, state.activeId),
        openToolIds: nextOpenToolIds,
        activeToolId: nextActiveToolId,
        toolView: nextActiveToolId ? state.toolView : 'overview'
      }
    })
  },

  renameSession: async (id, title) => {
    await window.awp.sessions.rename(id, title)
    await get().refreshSessions()
  },

  focusWindow: async (id) => {
    try {
      return await window.awp.sessions.focusWindow(id)
    } catch (error) {
      set({ error: String(error) })
      return false
    }
  },

  setTerminalPrefs: async (patch) => {
    const next = { ...get().terminalPrefs, ...patch }
    set({ terminalPrefs: next })
    try {
      const saved = await window.awp.settings.setTerminal(next)
      set({ terminalPrefs: saved })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setAppearance: async (mode) => {
    // 先本地生效，避免等 IPC 往返造成可感知的延迟
    set({ appearance: mode, resolvedTheme: applyTheme(mode) })
    try {
      const saved = await window.awp.settings.setAppearance(mode)
      set({ appearance: saved, resolvedTheme: applyTheme(saved) })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setResolvedTheme: (theme) => set({ resolvedTheme: theme }),

  setLaunchAtLogin: async (enabled) => {
    set({ launchAtLogin: enabled })
    try {
      const saved = await window.awp.settings.setLaunchAtLogin(enabled)
      set({ launchAtLogin: saved })
    } catch (error) {
      set({ launchAtLogin: !enabled, error: String(error) })
    }
  },

  setNotificationPrefs: async (patch) => {
    const next = { ...get().notificationPrefs, ...patch }
    set({ notificationPrefs: next })
    try {
      const saved = await window.awp.settings.setNotifications(next)
      set({ notificationPrefs: saved })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setAutoUpdateEnabled: async (enabled) => {
    try {
      const next = await window.awp.settings.setAutoUpdate(enabled)
      set({ updateState: next })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  checkForUpdate: async () => {
    try {
      const next = await window.awp.app.checkUpdate()
      set({ updateState: next })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setError: (message) => set({ error: message }),

  refreshGateSettings: async () => {
    try {
      set({ gateSettings: await window.awp.security.getSettings() })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setGateSettings: async (patch) => {
    try {
      const saved = await window.awp.security.setSettings(patch)
      set({ gateSettings: saved })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  exportDiagnostics: async () => {
    try {
      const bundle = await window.awp.security.exportDiagnostics()
      set({ diagnosticsPath: bundle.path })
    } catch (error) {
      set({ error: String(error) })
    }
  },

  revealDiagnostics: async () => {
    const path = get().diagnosticsPath
    if (!path) return
    try {
      await window.awp.security.revealDiagnostics(path)
    } catch (error) {
      set({ error: String(error) })
    }
  },

  setArchiveEnabled: async (enabled) => {
    if (get().archiveSaving || !get().archivePrivacy) return false
    set({ archiveSaving: true })
    try {
      await window.awp.settings.setArchiveEnabled(enabled)
      const archivePrivacy = await window.awp.settings.getArchivePrivacy()
      syncPrivacyProgress(archivePrivacy)
      set({ archivePrivacy })
      return archivePrivacy.decision === (enabled ? 'accepted' : 'declined')
    } catch (error) {
      set({ error: String(error) })
      return false
    } finally {
      set({ archiveSaving: false })
    }
  },

  settleConfirmation: (approved) => {
    const resolve = confirmResolver
    confirmResolver = null
    set({ pendingConfirmation: null })
    resolve?.(approved)
  }
}))

/**
 * 执行一次可能需要二次确认的调用。
 *
 * 主进程拒绝「未确认的破坏性调用」时，会在错误消息里带上挑战载荷；
 * 这里弹出确认框，用户同意后带着令牌回调主进程，再重试一次。
 * 没有挑战载荷的错误按普通错误抛出，行为与原来一致。
 */
export async function runConfirmed<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const request = decodeConfirmRequired(message)
    if (!request) throw error
    const approved = await new Promise<boolean>((resolve) => {
      confirmResolver = resolve
      useApp.setState({ pendingConfirmation: request })
    })
    if (!approved) throw new Error('操作已取消')
    const ok = await window.awp.security.approve(request.challengeId, request.token)
    if (!ok) throw new Error('确认已失效（超时或已被使用），请重试')
    return await fn()
  }
}

export function findAgent(agents: AgentRuntime[], id: string): AgentRuntime | undefined {
  return agents.find((agent) => agent.id === id)
}

export function findWorkspace(
  workspaces: WorkspaceRecord[],
  id: string | null | undefined
): WorkspaceRecord | undefined {
  if (!id) return undefined
  return workspaces.find((workspace) => workspace.id === id)
}
