import { z } from 'zod'

export const IPC = {
  appPing: 'app:ping',
  appInfo: 'app:info',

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

  archiveImport: 'archive:import',
  archiveStatus: 'archive:status',
  archiveSessions: 'archive:sessions',
  archiveEvents: 'archive:events',
  archiveSearch: 'archive:search',
  archiveStats: 'archive:stats',
  archiveRemove: 'archive:remove',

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

  evtPtyData: 'evt:pty:data',
  evtPtyExit: 'evt:pty:exit',
  evtSessionsChanged: 'evt:sessions:changed',
  evtArchiveChanged: 'evt:archive:changed',
  evtArchiveProgress: 'evt:archive:progress',
  evtActivityNew: 'evt:activity:new',
  evtChangesChanged: 'evt:changes:changed',
  evtEmbedLost: 'evt:embed:lost',
  evtEmbedHint: 'evt:embed:hint'
} as const

export const idSchema = z.string().min(1)

export const workspaceCreateSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).optional()
})

export const workspaceRemoveSchema = z.object({ id: idSchema })

export const sessionCreateSchema = z.object({
  agentId: z.string().min(1),
  workspaceId: idSchema,
  title: z.string().optional()
})

export const sessionIdSchema = z.object({ sessionId: idSchema })

export const sessionRenameSchema = z.object({
  sessionId: idSchema,
  title: z.string().min(1)
})

export const sessionStartSchema = z.object({
  sessionId: idSchema,
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  /** 仅在真正拉起新进程时写入一次，重复 start 不会重复派发 */
  initialInput: z.string().max(200_000).optional()
})

export const ptyWriteSchema = z.object({
  sessionId: idSchema,
  data: z.string()
})

export const ptyResizeSchema = z.object({
  sessionId: idSchema,
  cols: z.number().int().positive(),
  rows: z.number().int().positive()
})

export const terminalPrefsSchema = z.object({
  fontFamily: z.string().min(1).max(80),
  fontSize: z.number().int().min(8).max(40),
  fontWeight: z.number().int().min(100).max(800),
  lineHeight: z.number().min(0.8).max(2.2),
  cursorBlink: z.boolean()
})

export const appearanceModeSchema = z.enum(['system', 'light', 'dark'])

export const launchAtLoginSchema = z.boolean()

export const transcriptSchema = z.object({
  sessionId: idSchema,
  text: z.string().max(4_000_000),
  cols: z.number().int().positive(),
  rows: z.number().int().positive()
})

export const thumbRectSchema = z.object({
  sessionId: idSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(1),
  height: z.number().finite().min(1),
  /** renderer 的 CSS 像素 → 物理像素 */
  dpr: z.number().finite().positive(),
  /** renderer viewport 的 CSS 尺寸，用于和 HWND 客户区物理尺寸求真实缩放比 */
  viewportWidth: z.number().finite().positive(),
  viewportHeight: z.number().finite().positive()
})

export const embedVisibleSchema = z.object({
  sessionId: idSchema,
  visible: z.boolean()
})

export const archiveImportSchema = z
  .object({ agentId: z.string().min(1).optional() })
  .default({})

export const archiveEventsSchema = z.object({
  sessionId: idSchema,
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(10_000).default(2000)
})

export const archiveSearchSchema = z.object({
  query: z.string().trim().min(1).max(200),
  agentId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(50)
})

export const archiveRemoveSchema = z.object({ sessionId: idSchema })

export const changeSetIdSchema = z.object({ changeSetId: idSchema })

export const changeRefreshSchema = z.object({
  changeSetId: idSchema.optional(),
  sessionId: idSchema.optional()
})

export const changeFileSchema = z.object({ fileId: z.number().int().positive() })

export const changeHunkSchema = z.object({
  fileId: z.number().int().positive(),
  hunkIndex: z.number().int().min(0)
})

/** 仓库只接受主进程派生的 id，渲染层无法指定任意磁盘路径 */
export const gitRepoSchema = z.object({ repoId: z.string().min(1) })

export const gitDiffSchema = z.object({
  repoId: z.string().min(1),
  path: z.string().min(1)
})

export const gitCommitSchema = z.object({
  repoId: z.string().min(1),
  message: z.string().trim().min(1).max(2000)
})

export type WorkspaceCreateInput = z.infer<typeof workspaceCreateSchema>
export type SessionCreateInput = z.infer<typeof sessionCreateSchema>
export type SessionStartInput = z.infer<typeof sessionStartSchema>
export type PtyWriteInput = z.infer<typeof ptyWriteSchema>
export type PtyResizeInput = z.infer<typeof ptyResizeSchema>
export type ArchiveEventsInput = z.infer<typeof archiveEventsSchema>
export type ArchiveSearchInput = z.infer<typeof archiveSearchSchema>
export type ThumbRectInput = z.infer<typeof thumbRectSchema>
