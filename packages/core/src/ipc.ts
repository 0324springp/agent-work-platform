import { z } from 'zod'

// 通道常量搬到 channels.ts：preload 只能在 sandbox 下 import 零依赖的模块，
// 而本文件依赖 zod。详见 channels.ts 顶部注释。
export { IPC } from './channels'

export const idSchema = z.string().min(1)

export const workspaceCreateSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).optional()
})

export const workspaceRemoveSchema = z.object({ id: idSchema })

export const sessionCreateSchema = z.object({
  agentId: z.string().min(1),
  workspaceId: idSchema.nullable().optional(),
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

/** 应用内浮层开关：true = 有应用内模态 / 浮层界面正显示，被接管的窗口要让位 */
export const embedSetAppOverlaySchema = z.object({
  active: z.boolean()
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

/** 把 live 会话与某条归档会话关联起来 */
export const archiveLinkSchema = z.object({
  sessionId: idSchema,
  archiveSessionId: idSchema
})

/** 解除 live 会话与归档会话的关联 */
export const archiveUnlinkSchema = z.object({ sessionId: idSchema })

/** 读取统一历史列表 */
export const historyListSchema = z.object({
  agentId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(500).optional()
})

/** 读取统一 transcript（live + archived 合并） */
export const historyEventsSchema = z.object({
  sessionId: idSchema,
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(10_000).default(2000),
  /** 指定读哪一侧：live / archive / auto（自动合并） */
  source: z.enum(['live', 'archive', 'auto']).default('auto')
})

export const notificationPrefsSchema = z.object({
  /** 总开关 */
  enabled: z.boolean(),
  /** 会话进入等待时通知 */
  onWaiting: z.boolean(),
  /** 会话正常结束时通知 */
  onFinished: z.boolean(),
  /** 会话异常退出时通知 */
  onError: z.boolean()
})

/** 自动更新开关 */
export const autoUpdateEnabledSchema = z.boolean()

/** P2-6：归档数据读取开关（首次运行告知里的选择） */
export const archiveEnabledSchema = z.boolean()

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

/* -------------------------------- security --------------------------------- */

/**
 * 能力闸门开关。
 *
 * 三个开关互相独立，默认值写在 core 里（单一数据源）：
 * - audit：写审计日志，默认开
 * - enforce：闸门真正拦截，默认关
 * - requireConfirmation：破坏性操作要二次确认，默认关
 */
export const gateSettingsSchema = z.object({
  audit: z.boolean(),
  enforce: z.boolean(),
  requireConfirmation: z.boolean()
})

export const gateSettingsPatchSchema = z.object({
  audit: z.boolean().optional(),
  enforce: z.boolean().optional(),
  requireConfirmation: z.boolean().optional()
})

/** 确认一次破坏性操作：挑战 id + 令牌 */
export const securityApproveSchema = z.object({
  challengeId: z.string().min(1),
  token: z.string().min(1)
})

export type WorkspaceCreateInput = z.infer<typeof workspaceCreateSchema>
export type SessionCreateInput = z.infer<typeof sessionCreateSchema>
export type SessionStartInput = z.infer<typeof sessionStartSchema>
export type PtyWriteInput = z.infer<typeof ptyWriteSchema>
export type PtyResizeInput = z.infer<typeof ptyResizeSchema>
export type ArchiveEventsInput = z.infer<typeof archiveEventsSchema>
export type ArchiveSearchInput = z.infer<typeof archiveSearchSchema>
export type ThumbRectInput = z.infer<typeof thumbRectSchema>
export type NotificationPrefsInput = z.infer<typeof notificationPrefsSchema>
export type HistoryListInput = z.infer<typeof historyListSchema>
export type HistoryEventsInput = z.infer<typeof historyEventsSchema>
export type GateSettingsInput = z.infer<typeof gateSettingsSchema>
export type GateSettingsPatchInput = z.infer<typeof gateSettingsPatchSchema>
