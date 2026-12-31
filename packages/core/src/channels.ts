/**
 * IPC 通道常量表 —— 与任何运行时能力无关的纯数据。
 *
 * 为什么单独拆一个文件：
 * 主进程侧的 zod 校验 schema 与通道常量原本写在同一个模块（ipc.ts），
 * 而 ipc.ts 依赖 zod。preload 也从同一个模块取通道名，于是打包产物里
 * 出现了 `require("zod")`。
 *
 * 后果很实在：Electron 开启 sandbox 后，preload 里的 require 只能解析
 * electron / events / timers / url 四个内置模块，zod 不在其中，
 * preload 会在加载时直接抛错，contextBridge 根本没机会执行，
 * 渲染层拿不到 window.awp —— 整个应用是坏的。
 *
 * 所以：通道常量必须能被「零依赖」地 import。
 * 本文件不 import 任何东西（连 zod 都没有），preload 只从这里取通道名。
 *
 * ipc.ts 仍然 `export { IPC } from './channels'`，主进程侧的 import 路径不变。
 */

/** 全部 IPC 通道名。invoke 通道由渲染层发起，evt 通道由主进程推送。 */
export const IPC = {
  appPing: 'app:ping',
  appInfo: 'app:info',
  appCheckUpdate: 'app:check-update',

  agentsList: 'agents:list',
  agentsRefresh: 'agents:refresh',

  workspacesList: 'workspaces:list',
  workspacesCreate: 'workspaces:create',
  workspacesPick: 'workspaces:pick',
  workspacesRemove: 'workspaces:remove',
  workspacesReveal: 'workspaces:reveal',

  sessionsList: 'sessions:list',
  sessionsGet: 'sessions:get',
  sessionsCreate: 'sessions:create',
  sessionsStart: 'sessions:start',
  sessionsStop: 'sessions:stop',
  sessionsRestart: 'sessions:restart',
  sessionsRelaunch: 'sessions:relaunch',
  sessionsRemove: 'sessions:remove',
  sessionsRename: 'sessions:rename',
  sessionsFocusWindow: 'sessions:focus-window',
  sessionsThumbBind: 'sessions:thumb-bind',
  sessionsThumbUpdate: 'sessions:thumb-update',
  sessionsThumbUnbind: 'sessions:thumb-unbind',
  sessionsEmbedStart: 'sessions:embed-start',
  sessionsEmbedUpdate: 'sessions:embed-update',
  sessionsEmbedDetach: 'sessions:embed-detach',
  sessionsEmbedVisible: 'sessions:embed-visible',
  /** 应用内浮层（设置面板等）打开 / 关闭：主进程据此调整被接管窗口的层级 */
  embedSetAppOverlay: 'embed:set-app-overlay',
  sessionsScrollback: 'sessions:scrollback',
  sessionsSaveTranscript: 'sessions:save-transcript',

  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',

  settingsGetTerminal: 'settings:get-terminal',
  settingsSetTerminal: 'settings:set-terminal',
  settingsGetAppearance: 'settings:get-appearance',
  settingsSetAppearance: 'settings:set-appearance',
  settingsGetLaunchAtLogin: 'settings:get-launch-at-login',
  settingsSetLaunchAtLogin: 'settings:set-launch-at-login',
  settingsGetNotifications: 'settings:get-notifications',
  settingsSetNotifications: 'settings:set-notifications',
  settingsGetAutoUpdate: 'settings:get-auto-update',
  settingsSetAutoUpdate: 'settings:set-auto-update',
  settingsGetArchiveEnabled: 'settings:get-archive-enabled',
  settingsSetArchiveEnabled: 'settings:set-archive-enabled',

  archiveImport: 'archive:import',
  archiveStatus: 'archive:status',
  archiveSessions: 'archive:sessions',
  archiveEvents: 'archive:events',
  archiveSearch: 'archive:search',
  archiveStats: 'archive:stats',
  archiveRemove: 'archive:remove',
  archiveLinkSession: 'archive:link-session',
  archiveUnlinkSession: 'archive:unlink-session',
  archiveImportForSession: 'archive:import-for-session',
  historyList: 'history:list',
  historyEvents: 'history:events',

  activityList: 'activity:list',
  activityClear: 'activity:clear',

  changesList: 'changes:list',
  changesGet: 'changes:get',
  changesRefresh: 'changes:refresh',
  changesAcceptFile: 'changes:accept-file',
  changesRevertFile: 'changes:revert-file',
  changesAcceptHunk: 'changes:accept-hunk',
  changesRevertHunk: 'changes:revert-hunk',

  gitRepos: 'git:repos',
  gitStatus: 'git:status',
  gitDiff: 'git:diff',
  gitCommit: 'git:commit',
  gitRevertFile: 'git:revert-file',

  /* ------------------------------ security -------------------------------- */
  /** 读取能力闸门开关状态 */
  securityGetSettings: 'security:get-settings',
  /** 修改能力闸门开关状态 */
  securitySetSettings: 'security:set-settings',
  /** 生成诊断包（本地 zip），返回文件路径 */
  securityExportDiagnostics: 'security:export-diagnostics',
  /** 在文件管理器里定位诊断包 */
  securityRevealDiagnostics: 'security:reveal-diagnostics',
  /** 确认一次破坏性操作（主进程校验挑战令牌） */
  securityApprove: 'security:approve',

  /* ---------------------------- native-agent ------------------------------ */
  nativeAgentListThreads: 'native-agent:list-threads',
  nativeAgentCreateThread: 'native-agent:create-thread',
  nativeAgentOpenThread: 'native-agent:open-thread',
  nativeAgentDeleteThread: 'native-agent:delete-thread',
  nativeAgentRenameThread: 'native-agent:rename-thread',
  nativeAgentSendPrompt: 'native-agent:send-prompt',
  nativeAgentAbort: 'native-agent:abort',
  nativeAgentRespondApproval: 'native-agent:respond-approval',
  nativeAgentListModels: 'native-agent:list-models',
  nativeAgentListByokConfigs: 'native-agent:list-byok-configs',
  nativeAgentSaveByokConfig: 'native-agent:save-byok-config',
  nativeAgentDeleteByokConfig: 'native-agent:delete-byok-config',
  nativeAgentTestByokConnection: 'native-agent:test-byok-connection',
  nativeAgentPickFolder: 'native-agent:pick-folder',
  nativeAgentGetGitBranch: 'native-agent:get-git-branch',
  nativeAgentSetPermissionMode: 'native-agent:set-permission-mode',
  nativeAgentListSshHosts: 'native-agent:list-ssh-hosts',
  nativeAgentSaveSshHost: 'native-agent:save-ssh-host',
  nativeAgentDeleteSshHost: 'native-agent:delete-ssh-host',
  nativeAgentListFiles: 'native-agent:list-files',
  nativeAgentCompact: 'native-agent:compact',
  nativeAgentRevealFolder: 'native-agent:reveal-folder',
  nativeAgentGetOverview: 'native-agent:get-overview',
  nativeAgentSaveMcpServers: 'native-agent:save-mcp-servers',
  nativeAgentOpenConfigDir: 'native-agent:open-config-dir',
  nativeAgentListExtensionCommands: 'native-agent:list-extension-commands',
  nativeAgentImportResource: 'native-agent:import-resource',
  nativeAgentRemoveResource: 'native-agent:remove-resource',
  nativeAgentGetUseGlobalDir: 'native-agent:get-use-global-dir',
  nativeAgentSetUseGlobalDir: 'native-agent:set-use-global-dir',

  evtPtyData: 'evt:pty:data',
  evtPtyExit: 'evt:pty:exit',
  evtSessionsChanged: 'evt:sessions:changed',
  evtArchiveChanged: 'evt:archive:changed',
  evtArchiveProgress: 'evt:archive:progress',
  evtActivityNew: 'evt:activity:new',
  evtChangesChanged: 'evt:changes:changed',
  evtSessionWaiting: 'evt:session:waiting',
  evtNotification: 'evt:notification',
  evtUpdate: 'evt:update',
  evtEmbedLost: 'evt:embed:lost',
  evtEmbedHint: 'evt:embed:hint',
  evtNativeAgentEvent: 'evt:native-agent:event',
  evtNativeAgentApproval: 'evt:native-agent:approval'
} as const

/** 通道名联合类型 */
export type IpcChannel = (typeof IPC)[keyof typeof IPC]
