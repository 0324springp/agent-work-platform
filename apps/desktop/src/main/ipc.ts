import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import {
  DEFAULT_TERMINAL_PREFS,
  IPC,
  checkPathInside,
  gateSettingsPatchSchema,
  securityApproveSchema,
  archiveEventsSchema,
  archiveImportSchema,
  archiveRemoveSchema,
  archiveLinkSchema,
  archiveSearchSchema,
  archiveUnlinkSchema,
  appearanceModeSchema,
  autoUpdateEnabledSchema,
  changeFileSchema,
  changeHunkSchema,
  changeRefreshSchema,
  changeSetIdSchema,
  embedSetAppOverlaySchema,
  embedVisibleSchema,
  gitCommitSchema,
  gitDiffSchema,
  gitRepoSchema,
  historyEventsSchema,
  historyListSchema,
  launchAtLoginSchema,
  notificationPrefsSchema,
  ptyResizeSchema,
  ptyWriteSchema,
  sessionCreateSchema,
  sessionIdSchema,
  sessionRenameSchema,
  sessionStartSchema,
  terminalPrefsSchema,
  thumbRectSchema,
  transcriptSchema,
  workspaceCreateSchema,
  workspaceRemoveSchema,
  type AgentRuntime,
  type AppInfo,
  type NotificationPrefs,
  type SessionRecord,
  type TerminalPrefs,
  type UpdateState
} from '@awp/core'
import { detectAgents, getAgent, invalidateAgentCache } from './agents/detect'
import { piSessionHost } from './native-agent/pi-host'
import {
  deleteByokProviderConfig,
  listByokProviderConfigs,
  saveByokProviderConfig
} from './native-agent/vault'
import { listAvailableModels, testByokEndpoint } from './native-agent/stream-router'
import { readGitBranch } from './native-agent/git-info'
import { deleteSshHost, listSshHosts, saveSshHost } from './native-agent/ssh-store'
import { listWorkspaceFiles } from './native-agent/file-suggest'
import {
  ensurePiConfigSubdir,
  getAgentDirOverview,
  importLocalResource,
  listExtensionCommands,
  readUseGlobalPiDir,
  removeLocalResource,
  saveMcpServers,
  writeUseGlobalPiDir
} from './native-agent/agent-config'
import { basename } from 'node:path'
import { startInstallDiscovery } from './agents/install-paths'
import { startMsixDiscovery } from './agents/msix'
import {
  createSession,
  createWorkspace,
  getSession,
  getSetting,
  getWorkspace,
  listSessions,
  listWorkspaces,
  removeSession,
  removeWorkspace,
  setSetting,
  touchWorkspace,
  updateSession
} from './db/repositories'
import { ptyManager, readScrollback, writePtyMeta } from './pty/manager'
import {
  checkForUpdates,
  getUpdateState,
  writeAutoUpdateEnabled
} from './updater'
import { windowSessionManager } from './window/manager'
import { thumbnailManager } from './window/thumbnail'
import { embedManager } from './window/embed'
import { killProcessTree } from './window/process-kill'
import { bridge } from './bridge/client'
import {
  archiveStats,
  getArchivedSession,
  listArchivedEvents,
  listArchivedSessions,
  removeArchivedSession,
  searchArchive
} from './db/archive-repo'
import {
  getArchiveStatus,
  runArchiveImport,
  startArchiveService,
  stopArchiveServiceAndWait
} from './archive/importer'
import { clearArchivedData, isArchiveReadAllowed, readArchivePrivacy, resetArchiveMarkers, writeArchiveEnabled } from './privacy'
import { clearActivity, listActivity, recordSessionActivity } from './activity'
import { startFileActivity, stopFileActivity } from './file-activity'
import {
  acceptFile,
  acceptHunk,
  cleanupSessionChanges,
  ensureBaseline,
  getSet,
  listSets,
  refreshChanges,
  revertFile,
  revertHunk
} from './changes/service'
import { commitWorktree, diffForFile, revertWorktreeFile, statusForPath } from './changes/worktree'
import { listGitRepos, resolveRepoPath } from './changes/repos'
import { getBaseline } from './db/change-repo'
import { getDataDir, getMetaPath, getScrollbackPath, getTranscriptPath } from './env'
import { createLogger } from './logger'
import { approveChallenge, guardChannelCall, readGateSettings, writeGateSettings } from './gate'
import { diagnosticsDir, exportDiagnosticsBundle } from './diagnostics'
import { archiveEnabledSchema } from '@awp/core'
import {
  readAppearance,
  readLaunchAtLogin,
  readNotificationPrefs,
  writeAppearance,
  writeLaunchAtLogin,
  writeNotificationPrefs
} from './preferences'
import { listHistoryEvents, listHistorySessions } from './history/service'
import { assertNoConflictingWriter } from './sessions/guard'
import {
  findSessionByArchiveId,
  setSessionArchiveLink
} from './db/repositories'
import { unlink } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'

const log = createLogger('ipc')

function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function handle<S extends z.ZodType>(
  channel: string,
  schema: S,
  handler: (input: z.infer<S>, event: IpcMainInvokeEvent) => unknown | Promise<unknown>
): void {
  ipcMain.handle(channel, async (event, raw) => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      throw new Error(`参数校验失败 (${channel}): ${parsed.error.message}`)
    }
    try {
      // 能力闸门：所有通道统一在这里过一次判定。
      // 判定结果写审计日志；拦截与二次确认由开关控制（默认关，只记录不拦）。
      const guard = guardChannelCall(channel, parsed.data)
      if (guard.errorMessage) {
        log.warn('闸门拒绝调用', {
          channel,
          action: guard.decision.action,
          mode: guard.decision.mode,
          reason: guard.errorMessage
        })
        throw new Error(guard.errorMessage)
      }
      return await handler(parsed.data, event)
    } catch (error) {
      // 启动失败之类的问题以前只回到渲染层，日志里一个字都没有，排查极其困难
      log.error('IPC 调用失败', { channel, error: String(error) })
      throw error
    }
  })
}

function handleVoid(channel: string, handler: () => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async () => {
    try {
      // 能力闸门：与 handle() 走同一套判定
      const guard = guardChannelCall(channel, undefined)
      if (guard.errorMessage) {
        log.warn('闸门拒绝调用', {
          channel,
          action: guard.decision.action,
          mode: guard.decision.mode,
          reason: guard.errorMessage
        })
        throw new Error(guard.errorMessage)
      }
      return await handler()
    } catch (error) {
      log.error('IPC 调用失败', { channel, error: String(error) })
      throw error
    }
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function removeSessionFiles(sessionId: string): Promise<void> {
  await Promise.all([
    unlink(getScrollbackPath(sessionId)),
    unlink(getMetaPath(sessionId)),
    unlink(getTranscriptPath(sessionId))
  ]).catch(() => undefined)
}

export function registerIpc(): void {
  /* ---------------------------------- app --------------------------------- */

  handleVoid(IPC.appPing, () => 'pong')

  // 手动检查更新（设置页「检查更新」按钮）
  handleVoid(IPC.appCheckUpdate, async (): Promise<UpdateState> =>
    checkForUpdates(true)
  )

  handleVoid(IPC.appInfo, (): AppInfo => ({
    bridge: bridge.getStatusEvent(),
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    node: process.versions.node,
    chrome: process.versions.chrome ?? '',
    platform: `${process.platform} ${process.arch}`,
    dataDir: getDataDir()
  }))

  /* --------------------------------- agents -------------------------------- */

  handleVoid(IPC.agentsList, (): AgentRuntime[] => detectAgents())
  handleVoid(IPC.agentsRefresh, async (): Promise<AgentRuntime[]> => {
    await startInstallDiscovery()
    await startMsixDiscovery()
    invalidateAgentCache()
    return detectAgents(true)
  })

  /* ------------------------------- workspaces ------------------------------ */

  handleVoid(IPC.workspacesList, () => listWorkspaces())

  handle(IPC.workspacesCreate, workspaceCreateSchema, (input) => {
    const workspace = createWorkspace(input)
    log.info('添加工作区', { id: workspace.id, path: workspace.path })
    return workspace
  })

  handleVoid(IPC.workspacesPick, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    const dir = result.filePaths[0]
    if (result.canceled || !dir) return null
    return createWorkspace({ path: dir })
  })

  handle(IPC.workspacesRemove, workspaceRemoveSchema, async ({ id }) => {
    const sessions = listSessions().filter((s) => s.workspaceId === id)
    for (const session of sessions) {
      if (windowSessionManager.isRunning(session.id)) await windowSessionManager.stop(session.id)
      else if (ptyManager.isRunning(session.id)) ptyManager.stop(session.id)
      await removeSessionFiles(session.id)
    }
    removeWorkspace(id)
  })

  handle(IPC.sessionsScrollback, sessionIdSchema, ({ sessionId }) => readScrollback(sessionId))

  handle(IPC.sessionsSaveTranscript, transcriptSchema, ({ sessionId, text, cols, rows }) => {
    try {
      writeFileSync(getTranscriptPath(sessionId), text, 'utf8')
      writePtyMeta(sessionId, cols, rows)
    } catch (error) {
      log.warn('保存纯文本快照失败', { sessionId, error: String(error) })
    }
  })

  handle(IPC.workspacesReveal, workspaceRemoveSchema, async ({ id }) => {
    const workspace = getWorkspace(id)
    if (workspace) await shell.openPath(workspace.path)
  })

  /* -------------------------------- sessions ------------------------------- */

  handleVoid(IPC.sessionsList, () => listSessions())

  handle(IPC.sessionsGet, sessionIdSchema, ({ sessionId }) => getSession(sessionId))

  handle(IPC.sessionsCreate, sessionCreateSchema, (input): SessionRecord => {
    const agent = getAgent(input.agentId)
    if (!agent) throw new Error(`未知 Agent: ${input.agentId}`)
    if (!agent.available) throw new Error(`Agent「${agent.name}」未安装或不可用`)
    if (agent.control !== 'pty' && agent.control !== 'window') {
      throw new Error(`「${agent.name}」当前控制方式（${agent.control}）暂不支持`)
    }
    if (agent.control === 'window' && !agent.resolvedPath) {
      throw new Error(`未能定位「${agent.name}」的可执行文件，无法启动 GUI 会话`)
    }
    if (agent.control === 'window') {
      const workspace = input.workspaceId ? getWorkspace(input.workspaceId) : null
      const cwd = workspace?.path ?? (agent.resolvedPath ? dirname(agent.resolvedPath) : homedir())
      const session = createSession({
        agentId: agent.id,
        workspaceId: null,
        title: input.title?.trim() || agent.name,
        mode: 'window',
        cwd,
        argv: [agent.resolvedPath ?? agent.id, ...agent.spawn.args]
      })
      broadcast(IPC.evtSessionsChanged, { sessionId: session.id })
      recordSessionActivity(session, 'session', '创建 GUI 工具会话', `${agent.name} · 独立工具`)
      log.info('创建 GUI 工具会话', { id: session.id, agent: agent.id, cwd })
      return session
    }

    if (!input.workspaceId) {
      throw new Error('CLI 会话必须关联一个工作区')
    }
    const workspace = getWorkspace(input.workspaceId)
    if (!workspace) throw new Error('工作区不存在')

    const session = createSession({
      agentId: agent.id,
      workspaceId: workspace.id,
      title: input.title?.trim() || agent.name,
      mode: 'pty',
      cwd: workspace.path,
      argv: [agent.resolvedPath ?? agent.id, ...agent.spawn.args]
    })
    touchWorkspace(workspace.id)
    broadcast(IPC.evtSessionsChanged, {
      sessionId: session.id,
      workspaceId: workspace.id
    })
    recordSessionActivity(session, 'session', '创建会话', `${agent.name} · ${workspace.path}`)
    log.info('创建会话', { id: session.id, agent: agent.id, workspace: workspace.path })
    return session
  })

  handle(IPC.sessionsStart, sessionStartSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) throw new Error('会话不存在')
    const agent = getAgent(session.agentId)
    if (!agent) throw new Error('Agent 不可用')

    // 红线 #3：同一工作区不允许两个写型会话并发（独立 GUI 工具无工作区）
    assertNoConflictingWriter(session)

    if (session.mode === 'window') {
      await windowSessionManager.start(session, agent)
      if (session.workspaceId) startFileActivity(session)
      return
    }

    await ensureBaseline(session)
    ptyManager.start(session, agent, input.cols, input.rows, input.initialInput)
    startFileActivity(session)
    broadcast(IPC.evtSessionsChanged, {
      sessionId: session.id,
      workspaceId: session.workspaceId ?? undefined
    })
  })

  handle(IPC.sessionsStop, sessionIdSchema, async ({ sessionId }) => {
    await thumbnailManager.unbind(sessionId)
    await embedManager.detach(sessionId)
    stopFileActivity(sessionId)
    if (windowSessionManager.isRunning(sessionId)) {
      await windowSessionManager.stop(sessionId)
      return
    }
    ptyManager.stop(sessionId)
  })

  handle(IPC.sessionsRestart, sessionStartSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) throw new Error('会话不存在')
    const agent = getAgent(session.agentId)
    if (!agent) throw new Error('Agent 不可用')
    stopFileActivity(session.id)
    await ensureBaseline(session)

    if (session.mode === 'window') {
      if (windowSessionManager.isRunning(session.id)) {
        await windowSessionManager.stop(session.id)
        for (let i = 0; i < 40 && windowSessionManager.isRunning(session.id); i += 1) {
          await sleep(150)
        }
      }
      // 先停下自己，再检查工作区里还有没有别的写型会话
      assertNoConflictingWriter(session)
      await windowSessionManager.start(session, agent)
      startFileActivity(session)
      return
    }

    if (ptyManager.isRunning(session.id)) {
      ptyManager.stop(session.id)
      for (let i = 0; i < 40 && ptyManager.isRunning(session.id); i += 1) {
        await sleep(150)
      }
    }
    assertNoConflictingWriter(session)
    ptyManager.start(session, agent, input.cols, input.rows, input.initialInput)
    startFileActivity(session)
    broadcast(IPC.evtSessionsChanged, {
      sessionId: session.id,
      workspaceId: session.workspaceId
    })
  })

  /**
   * 「重启应用」：强制结束当前 GUI 进程（包括接管来的用户实例），再用 agent 声明的
   * 启动参数重新拉起。用于接管了旧参数实例、需要应用新嵌入参数的场景。
   */
  handle(IPC.sessionsRelaunch, sessionIdSchema, async ({ sessionId }) => {
    const session = getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const agent = getAgent(session.agentId)
    if (!agent) throw new Error('Agent 不存在')

    await thumbnailManager.unbind(sessionId)
    await embedManager.detach(sessionId)
    stopFileActivity(sessionId)

    if (windowSessionManager.isRunning(sessionId)) {
      await windowSessionManager.stop(sessionId, true)
      for (let i = 0; i < 40 && windowSessionManager.isRunning(sessionId); i += 1) {
        await sleep(150)
      }
    } else if (session.pid) {
      // 会话已结束但进程还在：同样强制结束，避免 start 直接接管旧实例
      await killProcessTree(session.pid)
      await bridge.killTree(session.pid)
      await sleep(500)
    }

    await ensureBaseline(session)
    await windowSessionManager.start(session, agent)
    startFileActivity(session)
    broadcast(IPC.evtSessionsChanged, {
      sessionId: session.id,
      workspaceId: session.workspaceId
    })
  })

  handle(IPC.sessionsFocusWindow, sessionIdSchema, async ({ sessionId }) => {
    const session = getSession(sessionId)
    if (!session?.hwnd) return false
    return bridge.windowFocus(session.hwnd)
  })

  handle(IPC.sessionsThumbBind, thumbRectSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) return null
    return thumbnailManager.bind(session, input)
  })

  handle(IPC.sessionsThumbUpdate, thumbRectSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) return false
    return thumbnailManager.update(session, input)
  })

  handle(IPC.sessionsThumbUnbind, sessionIdSchema, async ({ sessionId }) => {
    await thumbnailManager.unbind(sessionId)
  })

  handle(IPC.sessionsEmbedStart, thumbRectSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) return false
    return embedManager.embed(session, input)
  })

  handle(IPC.sessionsEmbedUpdate, thumbRectSchema, async (input) => {
    const session = getSession(input.sessionId)
    if (!session) return false
    return embedManager.update(session, input)
  })

  handle(IPC.sessionsEmbedDetach, sessionIdSchema, async ({ sessionId }) => {
    await embedManager.detach(sessionId)
  })

  handle(IPC.sessionsEmbedVisible, embedVisibleSchema, async ({ sessionId, visible }) => {
    await embedManager.setVisible(sessionId, visible)
  })

  handle(IPC.embedSetAppOverlay, embedSetAppOverlaySchema, async ({ active }) => {
    await embedManager.setAppOverlay(active)
  })

  handle(IPC.sessionsRemove, sessionIdSchema, async ({ sessionId }) => {
    const session = getSession(sessionId)
    await thumbnailManager.unbind(sessionId)
    await embedManager.detach(sessionId)
    stopFileActivity(sessionId)
    if (windowSessionManager.isRunning(sessionId)) await windowSessionManager.stop(sessionId)
    else if (ptyManager.isRunning(sessionId)) ptyManager.stop(sessionId)
    if (session) recordSessionActivity(session, 'session', '删除会话')
    const baseline = getBaseline(sessionId)
    await cleanupSessionChanges(sessionId, baseline?.repoRoot)
    removeSession(sessionId)
    await removeSessionFiles(sessionId)
    broadcast(IPC.evtSessionsChanged, {
      removedId: sessionId,
      workspaceId: session?.workspaceId
    })
  })

  handle(IPC.sessionsRename, sessionRenameSchema, ({ sessionId, title }) => {
    const session = getSession(sessionId)
    updateSession(sessionId, { title })
    broadcast(IPC.evtSessionsChanged, {
      sessionId,
      workspaceId: session?.workspaceId
    })
  })

  /* ---------------------------------- pty ---------------------------------- */

  handle(IPC.ptyWrite, ptyWriteSchema, ({ sessionId, data }) => {
    ptyManager.write(sessionId, data)
  })

  handle(IPC.ptyResize, ptyResizeSchema, ({ sessionId, cols, rows }) => {
    ptyManager.resize(sessionId, cols, rows)
  })

  /* --------------------------------- archive -------------------------------- */

  handleVoid(IPC.archiveStatus, () => getArchiveStatus())

  handle(IPC.archiveImport, archiveImportSchema, ({ agentId }) => {
    // P2-6：归档未开启时手动导入同样拒绝（入口在历史页，常规用户很少碰，但要兜住）
    if (!isArchiveReadAllowed()) {
      throw new Error('归档未获授权：请先在设置 → 隐私里同意读取本机 Agent 会话文件')
    }
    return runArchiveImport(agentId)
  })

  handleVoid(IPC.archiveSessions, () => listArchivedSessions())

  handle(IPC.archiveEvents, archiveEventsSchema, ({ sessionId, offset, limit }) =>
    listArchivedEvents(sessionId, offset, limit)
  )

  handle(IPC.archiveSearch, archiveSearchSchema, ({ query, agentId, limit }) =>
    searchArchive(query, agentId, limit)
  )

  handleVoid(IPC.archiveStats, () => archiveStats())

  handle(IPC.archiveRemove, archiveRemoveSchema, ({ sessionId }) => {
    removeArchivedSession(sessionId)
    broadcast(IPC.evtArchiveChanged)
  })

  /* ----------------------------- 统一历史 ------------------------------ */

  handle(IPC.historyList, historyListSchema, ({ agentId, limit }) =>
    listHistorySessions(agentId, limit)
  )

  handle(IPC.historyEvents, historyEventsSchema, ({ sessionId, offset, limit, source }) =>
    listHistoryEvents({ sessionId, offset, limit, source })
  )

  // 手动把 live 会话绑到某条归档会话；先解除旧绑定，保证一对一
  handle(IPC.archiveLinkSession, archiveLinkSchema, ({ sessionId, archiveSessionId }) => {
    const archive = getArchivedSession(archiveSessionId)
    if (!archive) throw new Error('归档会话不存在')
    const existing = findSessionByArchiveId(archiveSessionId)
    if (existing && existing.id !== sessionId) {
      setSessionArchiveLink(existing.id, null)
    }
    setSessionArchiveLink(sessionId, archiveSessionId)
    broadcast(IPC.evtArchiveChanged)
    broadcast(IPC.evtSessionsChanged, { sessionId })
    return true
  })

  handle(IPC.archiveUnlinkSession, archiveUnlinkSchema, ({ sessionId }) => {
    setSessionArchiveLink(sessionId, null)
    broadcast(IPC.evtArchiveChanged)
    broadcast(IPC.evtSessionsChanged, { sessionId })
    return true
  })

  /* -------------------------------- activity ------------------------------- */

  handleVoid(IPC.activityList, () => listActivity())
  handleVoid(IPC.activityClear, () => {
    clearActivity()
    return null
  })

  /* --------------------------------- changes -------------------------------- */

  handleVoid(IPC.changesList, () => listSets())
  handle(IPC.changesGet, changeSetIdSchema, ({ changeSetId }) => getSet(changeSetId))
  handle(IPC.changesRefresh, changeRefreshSchema, (input) => refreshChanges(input))
  handle(IPC.changesAcceptFile, changeFileSchema, ({ fileId }) => acceptFile(fileId))
  handle(IPC.changesRevertFile, changeFileSchema, ({ fileId }) => revertFile(fileId))
  handle(IPC.changesAcceptHunk, changeHunkSchema, ({ fileId, hunkIndex }) =>
    acceptHunk(fileId, hunkIndex)
  )
  handle(IPC.changesRevertHunk, changeHunkSchema, ({ fileId, hunkIndex }) =>
    revertHunk(fileId, hunkIndex)
  )

  /* ----------------------------------- git ---------------------------------- */

  // 仓库一律按主进程派生的 id 反查，渲染层无法指定任意磁盘路径
  handleVoid(IPC.gitRepos, () => listGitRepos())
  handle(IPC.gitStatus, gitRepoSchema, ({ repoId }) => statusForPath(resolveRepoPath(repoId)))
  handle(IPC.gitDiff, gitDiffSchema, ({ repoId, path }) =>
    diffForFile(resolveRepoPath(repoId), path)
  )
  handle(IPC.gitCommit, gitCommitSchema, async ({ repoId, message }) => {
    const result = await commitWorktree(resolveRepoPath(repoId), message)
    if (result.ok) broadcast(IPC.evtChangesChanged)
    return result
  })
  handle(IPC.gitRevertFile, gitDiffSchema, async ({ repoId, path }) => {
    await revertWorktreeFile(resolveRepoPath(repoId), path)
    broadcast(IPC.evtChangesChanged)
  })

  /* -------------------------------- settings ------------------------------- */

  handleVoid(IPC.settingsGetTerminal, readTerminalPrefs)

  handle(IPC.settingsSetTerminal, terminalPrefsSchema, (prefs): TerminalPrefs => {
    setSetting(TERMINAL_PREFS_KEY, JSON.stringify(prefs))
    return prefs
  })

  handleVoid(IPC.settingsGetAppearance, () => readAppearance())

  handle(IPC.settingsSetAppearance, appearanceModeSchema, (mode) => writeAppearance(mode))

  handleVoid(IPC.settingsGetLaunchAtLogin, () => readLaunchAtLogin())

  handle(IPC.settingsSetLaunchAtLogin, launchAtLoginSchema, (enabled) =>
    writeLaunchAtLogin(enabled)
  )

  handleVoid(IPC.settingsGetNotifications, (): NotificationPrefs =>
    readNotificationPrefs()
  )

  handle(
    IPC.settingsSetNotifications,
    notificationPrefsSchema,
    (prefs): NotificationPrefs => writeNotificationPrefs(prefs)
  )

  handleVoid(IPC.settingsGetAutoUpdate, (): UpdateState => getUpdateState())

  handle(
    IPC.settingsSetAutoUpdate,
    autoUpdateEnabledSchema,
    (enabled): UpdateState => {
      writeAutoUpdateEnabled(enabled)
      return getUpdateState()
    }
  )

  // P2-6：归档数据读取开关（首次运行告知里的选择）。
  // 关闭时先停服务再清数据：已导入的归档会话 / 事件 / 只读 ChangeSet 全部清空。
  handleVoid(IPC.settingsGetArchiveEnabled, readArchivePrivacy)

  handle(IPC.settingsSetArchiveEnabled, archiveEnabledSchema, async (enabled): Promise<boolean> => {
    writeArchiveEnabled(enabled)
    if (enabled) {
      void startArchiveService()
    } else {
      // 先等正在进行的读取停下，再清空，避免清完又被写回来
      await stopArchiveServiceAndWait()
      clearArchivedData()
      resetArchiveMarkers()
      broadcast(IPC.evtArchiveProgress, getArchiveStatus())
      broadcast(IPC.evtArchiveChanged)
      broadcast(IPC.evtChangesChanged)
    }
    return enabled
  })

  /* -------------------------------- security -------------------------------- */

  // 闸门开关：集中在一处，默认「只记录不拦截」
  handleVoid(IPC.securityGetSettings, () => readGateSettings())

  handle(IPC.securitySetSettings, gateSettingsPatchSchema, (patch) => writeGateSettings(patch))

  // 一键导出诊断包（本地 zip，用户自己决定发不发）
  handleVoid(IPC.securityExportDiagnostics, () => exportDiagnosticsBundle())

  handle(
    IPC.securityRevealDiagnostics,
    z.object({ path: z.string().min(1) }),
    async ({ path }) => {
      // 只允许定位应用自己生成的诊断包，不给「定位任意路径」开口子
      const check = checkPathInside(path, diagnosticsDir(), { flavor: 'win32' })
      if (!check.ok) throw new Error('只能定位应用数据目录下的诊断包')
      shell.showItemInFolder(path)
    }
  )

  // 破坏性操作的二次确认：主进程校验挑战 id + 令牌，伪造不了
  handle(IPC.securityApprove, securityApproveSchema, ({ challengeId, token }) =>
    approveChallenge(challengeId, token)
  )

  /* ------------------------------ native-agent ----------------------------- */

  piSessionHost.attach(
    (event) => broadcast(IPC.evtNativeAgentEvent, event),
    (req) => broadcast(IPC.evtNativeAgentApproval, req)
  )

  const byokModelSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    contextWindow: z.number().int().positive().optional(),
    maxTokens: z.number().int().positive().optional(),
    enabled: z.boolean().optional()
  })

  handleVoid(IPC.nativeAgentListThreads, () => piSessionHost.listThreads())

  handle(
    IPC.nativeAgentCreateThread,
    z.object({
      title: z.string().optional(),
      workspaceId: z.string().nullable().optional(),
      cwd: z.string().optional(),
      providerMode: z.enum(['byok', 'platform']).optional(),
      providerId: z.string().min(1),
      modelId: z.string().min(1),
      permissionMode: z.enum(['ask', 'full_access']).optional(),
      envKind: z.enum(['local', 'ssh']).optional(),
      sshHostId: z.string().nullable().optional()
    }),
    (input) => piSessionHost.createThread(input)
  )

  handle(
    IPC.nativeAgentOpenThread,
    z.object({ threadId: z.string().min(1) }),
    ({ threadId }) => piSessionHost.openThread(threadId)
  )

  handle(
    IPC.nativeAgentDeleteThread,
    z.object({ threadId: z.string().min(1) }),
    ({ threadId }) => piSessionHost.deleteThread(threadId)
  )

  handle(
    IPC.nativeAgentRenameThread,
    z.object({ threadId: z.string().min(1), title: z.string().min(1) }),
    ({ threadId, title }) => piSessionHost.renameThread(threadId, title)
  )

  handle(
    IPC.nativeAgentSendPrompt,
    z.object({
      threadId: z.string().min(1),
      text: z.string().min(1),
      modelOverride: z
        .object({
          providerId: z.string().min(1),
          modelId: z.string().min(1)
        })
        .optional()
    }),
    ({ threadId, text, modelOverride }) =>
      piSessionHost.sendPrompt(threadId, text, modelOverride)
  )

  handle(
    IPC.nativeAgentAbort,
    z.object({ threadId: z.string().min(1) }),
    ({ threadId }) => piSessionHost.abort(threadId)
  )

  handle(
    IPC.nativeAgentRespondApproval,
    z.object({
      requestId: z.string().min(1),
      decision: z.enum(['allow_once', 'allow_session', 'deny'])
    }),
    ({ requestId, decision }) => piSessionHost.respondApproval(requestId, decision)
  )

  handleVoid(IPC.nativeAgentListModels, () => listAvailableModels())
  handleVoid(IPC.nativeAgentListByokConfigs, () => listByokProviderConfigs())

  handle(
    IPC.nativeAgentSaveByokConfig,
    z.object({
      id: z.string().optional(),
      name: z.string().min(1),
      baseUrl: z.string().url(),
      apiKey: z.string().optional(),
      models: z.array(byokModelSchema).min(1)
    }),
    (input) => {
      const saved = saveByokProviderConfig(input)
      piSessionHost.invalidateProvider(saved.id)
      return saved
    }
  )

  handle(
    IPC.nativeAgentDeleteByokConfig,
    z.object({ id: z.string().min(1) }),
    ({ id }) => {
      piSessionHost.invalidateProvider(id)
      deleteByokProviderConfig(id)
    }
  )

  handle(
    IPC.nativeAgentTestByokConnection,
    z.object({
      id: z.string().optional(),
      baseUrl: z.string().url(),
      apiKey: z.string().optional()
    }),
    (input) => testByokEndpoint(input)
  )

  handleVoid(IPC.nativeAgentPickFolder, async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dirPath = res.filePaths[0]
    return {
      path: dirPath,
      name: basename(dirPath) || dirPath,
      gitBranch: readGitBranch(dirPath)
    }
  })

  handle(
    IPC.nativeAgentGetGitBranch,
    z.object({ dirPath: z.string().min(1) }),
    ({ dirPath }) => readGitBranch(dirPath)
  )

  handle(
    IPC.nativeAgentSetPermissionMode,
    z.object({
      threadId: z.string().min(1),
      mode: z.enum(['ask', 'full_access'])
    }),
    ({ threadId, mode }) => piSessionHost.setPermissionMode(threadId, mode)
  )

  handleVoid(IPC.nativeAgentListSshHosts, () => listSshHosts())

  handle(
    IPC.nativeAgentSaveSshHost,
    z.object({
      id: z.string().optional(),
      name: z.string().min(1),
      host: z.string().min(1),
      port: z.number().int().positive().max(65535).optional(),
      user: z.string().min(1),
      remotePath: z.string().optional(),
      privateKeyPath: z.string().optional(),
      password: z.string().optional()
    }),
    (input) => saveSshHost(input)
  )

  handle(
    IPC.nativeAgentDeleteSshHost,
    z.object({ id: z.string().min(1) }),
    ({ id }) => deleteSshHost(id)
  )

  handle(
    IPC.nativeAgentListFiles,
    z.object({ dirPath: z.string().min(1), query: z.string().optional() }),
    ({ dirPath, query }) => listWorkspaceFiles(dirPath, query ?? '')
  )

  handle(
    IPC.nativeAgentCompact,
    z.object({ threadId: z.string().min(1) }),
    ({ threadId }) => piSessionHost.compact(threadId)
  )

  handle(
    IPC.nativeAgentRevealFolder,
    z.object({ dirPath: z.string().min(1) }),
    async ({ dirPath }) => {
      const target = dirPath.toLowerCase()
      const knownThreads = piSessionHost.listThreads()
      const knownWorkspaces = listWorkspaces()
      const allowed =
        knownThreads.some((t) => t.cwd.toLowerCase() === target) ||
        knownWorkspaces.some((w) => w.path.toLowerCase() === target)
      if (!allowed) {
        throw new Error('只能打开已关联工作区或对话记录的项目目录')
      }
      await shell.openPath(dirPath)
    }
  )

  handleVoid(IPC.nativeAgentGetOverview, () => getAgentDirOverview())

  handle(
    IPC.nativeAgentSaveMcpServers,
    z.array(
      z.object({
        name: z.string().min(1),
        command: z.string(),
        args: z.array(z.string()),
        url: z.string().optional(),
        enabled: z.boolean()
      })
    ),
    (servers) => saveMcpServers(servers)
  )

  handle(
    IPC.nativeAgentOpenConfigDir,
    z.object({
      sub: z.enum(['root', 'skills', 'agents', 'extensions', 'sessions']).optional()
    }),
    async ({ sub }) => {
      await shell.openPath(ensurePiConfigSubdir(sub ?? 'root'))
    }
  )

  handle(
    IPC.nativeAgentListExtensionCommands,
    z.object({ cwd: z.string().optional() }).optional(),
    (input) => listExtensionCommands(input?.cwd)
  )

  handle(
    IPC.nativeAgentImportResource,
    z.object({
      kind: z.enum(['skill', 'extension']),
      mode: z.enum(['directory', 'file'])
    }),
    async ({ kind, mode }) => {
      const res = await dialog.showOpenDialog({
        properties: [mode === 'directory' ? 'openDirectory' : 'openFile'],
        ...(mode === 'file'
          ? { filters: [{ name: 'Pi Extension', extensions: ['ts', 'js', 'mjs'] }] }
          : {})
      })
      if (res.canceled || !res.filePaths[0]) return null
      return importLocalResource(kind, res.filePaths[0])
    }
  )

  handle(
    IPC.nativeAgentRemoveResource,
    z.object({
      kind: z.enum(['skill', 'agent', 'extension']),
      id: z.string().min(1)
    }),
    ({ kind, id }) => removeLocalResource(kind, id)
  )

  handleVoid(IPC.nativeAgentGetUseGlobalDir, () => readUseGlobalPiDir())

  handle(IPC.nativeAgentSetUseGlobalDir, z.boolean(), (enabled) => {
    const next = writeUseGlobalPiDir(enabled)
    piSessionHost.invalidateAll()
    return next
  })

  log.info('IPC 已注册')
}

const TERMINAL_PREFS_KEY = 'terminal.prefs'

function readTerminalPrefs(): TerminalPrefs {
  const raw = getSetting(TERMINAL_PREFS_KEY)
  if (!raw) return DEFAULT_TERMINAL_PREFS
  try {
    const parsed = terminalPrefsSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : DEFAULT_TERMINAL_PREFS
  } catch {
    return DEFAULT_TERMINAL_PREFS
  }
}
