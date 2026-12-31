import type { ArchivePrivacy } from './privacy'
import type {
  AgentDirOverview,
  AgentExtensionCommand,
  AgentMcpServer,
  ByokConnectionTestResult,
  ByokProviderConfig,
  ByokProviderSaveInput,
  NativeAgentApprovalDecision,
  NativeAgentCreateThreadInput,
  NativeAgentEvent,
  NativeAgentModelItem,
  NativeAgentPermissionMode,
  NativeAgentThreadDetail,
  NativeAgentThreadMeta,
  NativeAgentToolApprovalRequest,
  PickedFolderInfo,
  SshHostConfig,
  SshHostSaveInput
} from './native-agent'
import type {
  ActivityEvent,
  AgentRuntime,
  AppearanceMode,
  AppInfo,
  DiagnosticsBundleResult,
  ChangeSet,
  ChangeSetDetail,
  GitCommitResult,
  GitFileDiff,
  GitRepo,
  GitStatus,
  NotificationPrefs,
  PtyDataEvent,
  PtyExitEvent,
  SessionRecord,
  SessionScrollback,
  SessionsChangedEvent,
  SessionStatus,
  TerminalPrefs,
  TranscriptInput,
  UpdateState,
  WorkspaceRecord
} from './types'
import type {
  ArchivedEvent,
  ArchivedSession,
  ArchiveSearchHit,
  ArchiveStats,
  ArchiveStatus,
  HistorySession,
  TranscriptEvent
} from './archive'
import type {
  ArchiveSearchInput,
  HistoryEventsInput,
  HistoryListInput,
  ThumbRectInput
} from './ipc'
import type {
  PtyResizeInput,
  PtyWriteInput,
  SessionCreateInput,
  SessionStartInput,
  WorkspaceCreateInput,
  GateSettingsPatchInput
} from './ipc'
import type { GateSettings } from './gate'
import type { EmbedHintEvent } from './bridge-protocol'

/** 会话等待状态变化事件 */
export interface SessionWaitingEvent {
  sessionId: string
  waiting: boolean
  reason: string | null
  status: SessionStatus | null
  waitingSince: number | null
}

/** 系统通知事件（点击后跳回对应会话） */
export interface NotificationEvent {
  sessionId: string
  title: string
  body: string
  kind: 'waiting' | 'finished' | 'error'
}

/** preload 暴露到 window.awp 的完整契约 */
export interface AwpApi {
  app: {
    ping(): Promise<string>
    info(): Promise<AppInfo>
    /** 手动触发一次更新检查 */
    checkUpdate(): Promise<UpdateState>
  }
  agents: {
    list(): Promise<AgentRuntime[]>
    refresh(): Promise<AgentRuntime[]>
  }
  workspaces: {
    list(): Promise<WorkspaceRecord[]>
    create(input: WorkspaceCreateInput): Promise<WorkspaceRecord>
    pick(): Promise<WorkspaceRecord | null>
    remove(id: string): Promise<void>
    reveal(id: string): Promise<void>
  }
  sessions: {
    list(): Promise<SessionRecord[]>
    get(sessionId: string): Promise<SessionRecord | null>
    create(input: SessionCreateInput): Promise<SessionRecord>
    start(input: SessionStartInput): Promise<void>
    stop(sessionId: string): Promise<void>
    restart(input: SessionStartInput): Promise<void>
    relaunch(sessionId: string): Promise<void>
    remove(sessionId: string): Promise<void>
    rename(sessionId: string, title: string): Promise<void>
    focusWindow(sessionId: string): Promise<boolean>
    thumbBind(input: ThumbRectInput): Promise<number | null>
    thumbUpdate(input: ThumbRectInput): Promise<boolean>
    thumbUnbind(sessionId: string): Promise<void>
    embedStart(input: ThumbRectInput): Promise<boolean>
    embedUpdate(input: ThumbRectInput): Promise<boolean>
    embedDetach(sessionId: string): Promise<void>
    embedVisible(sessionId: string, visible: boolean): Promise<void>
    scrollback(sessionId: string): Promise<SessionScrollback>
    saveTranscript(input: TranscriptInput): Promise<void>
  }
  pty: {
    write(input: PtyWriteInput): Promise<void>
    resize(input: PtyResizeInput): Promise<void>
  }
  embed: {
    /**
     * 通知主进程：应用内浮层（设置面板 / 体检 / 首次向导 / 二次确认等）已打开 / 关闭。
     * 打开期间被接管的第三方窗口必须让位，不能盖住工作台自己的界面。
     */
    setAppOverlay(active: boolean): Promise<void>
  }
  archive: {
    import(agentId?: string): Promise<ArchiveStatus>
    status(): Promise<ArchiveStatus>
    sessions(): Promise<ArchivedSession[]>
    events(sessionId: string, offset?: number, limit?: number): Promise<ArchivedEvent[]>
    search(input: ArchiveSearchInput): Promise<ArchiveSearchHit[]>
    stats(): Promise<ArchiveStats>
    remove(sessionId: string): Promise<void>
    linkSession(sessionId: string, archiveSessionId: string): Promise<boolean>
    unlinkSession(sessionId: string): Promise<boolean>
  }
  history: {
    list(input?: HistoryListInput): Promise<HistorySession[]>
    events(input: HistoryEventsInput): Promise<TranscriptEvent[]>
  }
  settings: {
    getTerminal(): Promise<TerminalPrefs>
    setTerminal(prefs: TerminalPrefs): Promise<TerminalPrefs>
    getAppearance(): Promise<AppearanceMode>
    setAppearance(mode: AppearanceMode): Promise<AppearanceMode>
    getLaunchAtLogin(): Promise<boolean>
    setLaunchAtLogin(enabled: boolean): Promise<boolean>
    getNotifications(): Promise<NotificationPrefs>
    setNotifications(prefs: NotificationPrefs): Promise<NotificationPrefs>
    getAutoUpdate(): Promise<UpdateState>
    setAutoUpdate(enabled: boolean): Promise<UpdateState>
    /** 归档偏好，默认开启。是否已经授权须看 getArchivePrivacy 的 decision。 */
    getArchiveEnabled(): Promise<boolean>
    getArchivePrivacy(): Promise<ArchivePrivacy>
    /** 明确同意或拒绝；true 会启动导入，false 会停止并清空已导入的归档数据。 */
    setArchiveEnabled(enabled: boolean): Promise<boolean>
  }
  activity: {
    list(): Promise<ActivityEvent[]>
    clear(): Promise<void>
  }
  security: {
    /** 读取能力闸门开关（已合并环境变量覆盖） */
    getSettings(): Promise<GateSettings>
    /** 修改能力闸门开关 */
    setSettings(patch: GateSettingsPatchInput): Promise<GateSettings>
    /** 生成本地诊断包（zip），返回文件路径 */
    exportDiagnostics(): Promise<DiagnosticsBundleResult>
    /** 在文件管理器里定位诊断包 */
    revealDiagnostics(path: string): Promise<void>
    /** 确认一次破坏性操作：主进程校验挑战 id + 令牌 */
    approve(challengeId: string, token: string): Promise<boolean>
  },
  changes: {
    list(): Promise<ChangeSet[]>
    get(changeSetId: string): Promise<ChangeSetDetail | null>
    refresh(input: { changeSetId?: string; sessionId?: string }): Promise<ChangeSetDetail | null>
    acceptFile(fileId: number): Promise<ChangeSetDetail>
    revertFile(fileId: number): Promise<ChangeSetDetail>
    acceptHunk(fileId: number, hunkIndex: number): Promise<ChangeSetDetail>
    revertHunk(fileId: number, hunkIndex: number): Promise<ChangeSetDetail>
  }
  git: {
    repos(): Promise<GitRepo[]>
    status(repoId: string): Promise<GitStatus>
    diff(repoId: string, path: string): Promise<GitFileDiff>
    commit(repoId: string, message: string): Promise<GitCommitResult>
    revertFile(repoId: string, path: string): Promise<void>
  }
  nativeAgent: {
    listThreads(): Promise<NativeAgentThreadMeta[]>
    createThread(input: NativeAgentCreateThreadInput): Promise<NativeAgentThreadDetail>
    openThread(threadId: string): Promise<NativeAgentThreadDetail>
    deleteThread(threadId: string): Promise<void>
    renameThread(threadId: string, title: string): Promise<NativeAgentThreadMeta>
    sendPrompt(
      threadId: string,
      text: string,
      modelOverride?: { providerId: string; modelId: string }
    ): Promise<void>
    abort(threadId: string): Promise<void>
    respondApproval(requestId: string, decision: NativeAgentApprovalDecision): Promise<void>
    listModels(): Promise<NativeAgentModelItem[]>
    listByokConfigs(): Promise<ByokProviderConfig[]>
    saveByokConfig(input: ByokProviderSaveInput): Promise<ByokProviderConfig>
    deleteByokConfig(id: string): Promise<void>
    testByokConnection(input: {
      id?: string
      baseUrl: string
      apiKey?: string
    }): Promise<ByokConnectionTestResult>
    pickFolder(): Promise<PickedFolderInfo | null>
    getGitBranch(dirPath: string): Promise<string | null>
    setPermissionMode(threadId: string, mode: NativeAgentPermissionMode): Promise<void>
    listSshHosts(): Promise<SshHostConfig[]>
    saveSshHost(input: SshHostSaveInput): Promise<SshHostConfig>
    deleteSshHost(id: string): Promise<void>
    listFiles(
      dirPath: string,
      query?: string
    ): Promise<Array<{ path: string; isDir: boolean }>>
    compact(threadId: string): Promise<void>
    revealFolder(dirPath: string): Promise<void>
    getOverview(): Promise<AgentDirOverview>
    saveMcpServers(servers: AgentMcpServer[]): Promise<AgentMcpServer[]>
    openConfigDir(sub?: 'root' | 'skills' | 'agents' | 'extensions' | 'sessions'): Promise<void>
    listExtensionCommands(cwd?: string): Promise<AgentExtensionCommand[]>
    importResource(
      kind: 'skill' | 'extension',
      mode: 'directory' | 'file'
    ): Promise<{ ok: boolean; name?: string; error?: string } | null>
    removeResource(kind: 'skill' | 'agent' | 'extension', id: string): Promise<void>
    getUseGlobalDir(): Promise<boolean>
    setUseGlobalDir(enabled: boolean): Promise<boolean>
  }
  onPtyData(callback: (event: PtyDataEvent) => void): () => void
  onPtyExit(callback: (event: PtyExitEvent) => void): () => void
  onSessionsChanged(callback: (event: SessionsChangedEvent) => void): () => void
  onActivityNew(callback: (event: ActivityEvent) => void): () => void
  onChangesChanged(callback: () => void): () => void
  onEmbedLost(callback: (event: { sessionId: string; reason: string }) => void): () => void
  onEmbedHint(callback: (event: EmbedHintEvent) => void): () => void
  onArchiveChanged(callback: () => void): () => void
  onArchiveProgress(callback: (status: ArchiveStatus) => void): () => void
  onSessionWaiting(
    callback: (event: SessionWaitingEvent) => void
  ): () => void
  onNotification(callback: (event: NotificationEvent) => void): () => void
  onUpdate(callback: (state: UpdateState) => void): () => void
  onNativeAgentEvent(callback: (event: NativeAgentEvent) => void): () => void
  onNativeAgentApproval(
    callback: (req: NativeAgentToolApprovalRequest) => void
  ): () => void
}
