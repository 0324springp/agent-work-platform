import type {
  ActivityEvent,
  AgentRuntime,
  AppearanceMode,
  AppInfo,
  ChangeSet,
  ChangeSetDetail,
  GitCommitResult,
  GitFileDiff,
  GitRepo,
  GitStatus,
  PtyDataEvent,
  PtyExitEvent,
  SessionRecord,
  SessionScrollback,
  SessionsChangedEvent,
  TerminalPrefs,
  TranscriptInput,
  WorkspaceRecord
} from './types'
import type {
  ArchivedEvent,
  ArchivedSession,
  ArchiveSearchHit,
  ArchiveStats,
  ArchiveStatus
} from './archive'
import type { ArchiveSearchInput, ThumbRectInput } from './ipc'
import type {
  PtyResizeInput,
  PtyWriteInput,
  SessionCreateInput,
  SessionStartInput,
  WorkspaceCreateInput
} from './ipc'

/** preload 暴露到 window.awp 的完整契约 */
export interface AwpApi {
  app: {
    ping(): Promise<string>
    info(): Promise<AppInfo>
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
  archive: {
    import(agentId?: string): Promise<ArchiveStatus>
    status(): Promise<ArchiveStatus>
    sessions(): Promise<ArchivedSession[]>
    events(sessionId: string, offset?: number, limit?: number): Promise<ArchivedEvent[]>
    search(input: ArchiveSearchInput): Promise<ArchiveSearchHit[]>
    stats(): Promise<ArchiveStats>
    remove(sessionId: string): Promise<void>
  }
  settings: {
    getTerminal(): Promise<TerminalPrefs>
    setTerminal(prefs: TerminalPrefs): Promise<TerminalPrefs>
    getAppearance(): Promise<AppearanceMode>
    setAppearance(mode: AppearanceMode): Promise<AppearanceMode>
    getLaunchAtLogin(): Promise<boolean>
    setLaunchAtLogin(enabled: boolean): Promise<boolean>
  }
  activity: {
    list(): Promise<ActivityEvent[]>
    clear(): Promise<void>
  }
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
  onPtyData(callback: (event: PtyDataEvent) => void): () => void
  onPtyExit(callback: (event: PtyExitEvent) => void): () => void
  onSessionsChanged(callback: (event: SessionsChangedEvent) => void): () => void
  onActivityNew(callback: (event: ActivityEvent) => void): () => void
  onChangesChanged(callback: () => void): () => void
  onEmbedLost(callback: (event: { sessionId: string; reason: string }) => void): () => void
  onEmbedHint(callback: (event: { sessionId: string; reason: string }) => void): () => void
  onArchiveChanged(callback: () => void): () => void
  onArchiveProgress(callback: (status: ArchiveStatus) => void): () => void
}
