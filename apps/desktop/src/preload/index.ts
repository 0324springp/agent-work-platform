import { contextBridge, ipcRenderer } from 'electron'
// 通道常量必须从零依赖的模块取：sandbox 下 preload 的 require 只能解析
// electron / events / timers / url，从 '@awp/core' 根入口会把 zod 拖进来，
// preload 会在加载时直接抛错，window.awp 根本不会出现。
// 类型是 import type，编译后会被完全擦掉，不会产生运行时依赖。
import { IPC } from '@awp/core/channels'
import type {
  ActivityEvent,
  ArchivePrivacy,
  AwpApi,
  EmbedHintEvent,
  NotificationEvent,
  SessionWaitingEvent,
  SessionsChangedEvent,
  UpdateState
} from '@awp/core'

const invoke = <T>(channel: string, payload?: unknown): Promise<T> => ipcRenderer.invoke(channel, payload)

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: AwpApi = {
  app: {
    ping: () => invoke<string>(IPC.appPing),
    info: () => invoke(IPC.appInfo),
    checkUpdate: () => invoke(IPC.appCheckUpdate)
  },
  agents: {
    list: () => invoke(IPC.agentsList),
    refresh: () => invoke(IPC.agentsRefresh)
  },
  workspaces: {
    list: () => invoke(IPC.workspacesList),
    create: (input) => invoke(IPC.workspacesCreate, input),
    pick: () => invoke(IPC.workspacesPick),
    remove: (id) => invoke(IPC.workspacesRemove, { id }),
    reveal: (id) => invoke(IPC.workspacesReveal, { id })
  },
  sessions: {
    list: () => invoke(IPC.sessionsList),
    get: (sessionId) => invoke(IPC.sessionsGet, { sessionId }),
    create: (input) => invoke(IPC.sessionsCreate, input),
    start: (input) => invoke(IPC.sessionsStart, input),
    stop: (sessionId) => invoke(IPC.sessionsStop, { sessionId }),
    restart: (input) => invoke(IPC.sessionsRestart, input),
    relaunch: (sessionId) => invoke(IPC.sessionsRelaunch, { sessionId }),
    remove: (sessionId) => invoke(IPC.sessionsRemove, { sessionId }),
    rename: (sessionId, title) => invoke(IPC.sessionsRename, { sessionId, title }),
    focusWindow: (sessionId) => invoke(IPC.sessionsFocusWindow, { sessionId }),
    thumbBind: (input) => invoke(IPC.sessionsThumbBind, input),
    thumbUpdate: (input) => invoke(IPC.sessionsThumbUpdate, input),
    thumbUnbind: (sessionId) => invoke(IPC.sessionsThumbUnbind, { sessionId }),
    embedStart: (input) => invoke(IPC.sessionsEmbedStart, input),
    embedUpdate: (input) => invoke(IPC.sessionsEmbedUpdate, input),
    embedDetach: (sessionId) => invoke(IPC.sessionsEmbedDetach, { sessionId }),
    embedVisible: (sessionId, visible) => invoke(IPC.sessionsEmbedVisible, { sessionId, visible }),
    scrollback: (sessionId) => invoke(IPC.sessionsScrollback, { sessionId }),
    saveTranscript: (input) => invoke(IPC.sessionsSaveTranscript, input)
  },
  pty: {
    write: (input) => invoke(IPC.ptyWrite, input),
    resize: (input) => invoke(IPC.ptyResize, input)
  },
  embed: {
    setAppOverlay: (active) => invoke(IPC.embedSetAppOverlay, { active })
  },
  archive: {
    import: (agentId) => invoke(IPC.archiveImport, { agentId }),
    status: () => invoke(IPC.archiveStatus),
    sessions: () => invoke(IPC.archiveSessions),
    events: (sessionId, offset = 0, limit = 2000) =>
      invoke(IPC.archiveEvents, { sessionId, offset, limit }),
    search: (input) => invoke(IPC.archiveSearch, input),
    stats: () => invoke(IPC.archiveStats),
    remove: (sessionId) => invoke(IPC.archiveRemove, { sessionId }),
    linkSession: (sessionId, archiveSessionId) =>
      invoke(IPC.archiveLinkSession, { sessionId, archiveSessionId }),
    unlinkSession: (sessionId) => invoke(IPC.archiveUnlinkSession, { sessionId })
  },
  history: {
    list: (input) => invoke(IPC.historyList, input ?? {}),
    events: (input) => invoke(IPC.historyEvents, input)
  },
  settings: {
    getTerminal: () => invoke(IPC.settingsGetTerminal),
    setTerminal: (prefs) => invoke(IPC.settingsSetTerminal, prefs),
    getAppearance: () => invoke(IPC.settingsGetAppearance),
    setAppearance: (mode) => invoke(IPC.settingsSetAppearance, mode),
    getLaunchAtLogin: () => invoke(IPC.settingsGetLaunchAtLogin),
    setLaunchAtLogin: (enabled) => invoke(IPC.settingsSetLaunchAtLogin, enabled),
    getNotifications: () => invoke(IPC.settingsGetNotifications),
    getAutoUpdate: () => invoke(IPC.settingsGetAutoUpdate),
    setAutoUpdate: (enabled) => invoke(IPC.settingsSetAutoUpdate, enabled),
    getArchiveEnabled: async () => (await invoke<ArchivePrivacy>(IPC.settingsGetArchiveEnabled)).enabled,
    getArchivePrivacy: () => invoke(IPC.settingsGetArchiveEnabled),
    setArchiveEnabled: (enabled) => invoke(IPC.settingsSetArchiveEnabled, enabled),
    setNotifications: (prefs) => invoke(IPC.settingsSetNotifications, prefs)
  },
  activity: {
    list: () => invoke(IPC.activityList),
    clear: () => invoke(IPC.activityClear)
  },
  security: {
    getSettings: () => invoke(IPC.securityGetSettings),
    setSettings: (patch) => invoke(IPC.securitySetSettings, patch),
    exportDiagnostics: () => invoke(IPC.securityExportDiagnostics),
    revealDiagnostics: (path) => invoke(IPC.securityRevealDiagnostics, { path }),
    approve: (challengeId, token) =>
      invoke(IPC.securityApprove, { challengeId, token })
  },
  changes: {
    list: () => invoke(IPC.changesList),
    get: (changeSetId) => invoke(IPC.changesGet, { changeSetId }),
    refresh: (input) => invoke(IPC.changesRefresh, input),
    acceptFile: (fileId) => invoke(IPC.changesAcceptFile, { fileId }),
    revertFile: (fileId) => invoke(IPC.changesRevertFile, { fileId }),
    acceptHunk: (fileId, hunkIndex) => invoke(IPC.changesAcceptHunk, { fileId, hunkIndex }),
    revertHunk: (fileId, hunkIndex) => invoke(IPC.changesRevertHunk, { fileId, hunkIndex })
  },
  git: {
    repos: () => invoke(IPC.gitRepos),
    status: (repoId) => invoke(IPC.gitStatus, { repoId }),
    diff: (repoId, path) => invoke(IPC.gitDiff, { repoId, path }),
    commit: (repoId, message) => invoke(IPC.gitCommit, { repoId, message }),
    revertFile: (repoId, path) => invoke(IPC.gitRevertFile, { repoId, path })
  },
  onPtyData: (callback) => subscribe(IPC.evtPtyData, callback),
  onPtyExit: (callback) => subscribe(IPC.evtPtyExit, callback),
  onSessionsChanged: (callback) =>
    subscribe<SessionsChangedEvent>(IPC.evtSessionsChanged, (payload) => callback(payload ?? {})),
  onActivityNew: (callback) => subscribe<ActivityEvent>(IPC.evtActivityNew, callback),
  onChangesChanged: (callback) => subscribe(IPC.evtChangesChanged, () => callback()),
  onEmbedLost: (callback) =>
    subscribe<{ sessionId: string; reason: string }>(IPC.evtEmbedLost, callback),
  onEmbedHint: (callback) =>
    subscribe<EmbedHintEvent>(IPC.evtEmbedHint, callback),
  onArchiveChanged: (callback) => subscribe(IPC.evtArchiveChanged, () => callback()),
  onArchiveProgress: (callback) => subscribe(IPC.evtArchiveProgress, callback),
  onSessionWaiting: (callback) =>
    subscribe<SessionWaitingEvent>(IPC.evtSessionWaiting, (payload) =>
      callback(payload)
    ),
  onNotification: (callback) =>
    subscribe<NotificationEvent>(IPC.evtNotification, (payload) => callback(payload)),
  onUpdate: (callback) => subscribe<UpdateState>(IPC.evtUpdate, (payload) => callback(payload))
}

contextBridge.exposeInMainWorld('awp', api)
