import { z } from 'zod'
import type { BridgeStatusEvent } from './bridge-protocol'
import type { AgentMsixHints, MsixTarget } from './msix'

/** Agent 的存在形态 */
export type AgentKind = 'cli' | 'gui' | 'extension'

/** 我们对 Agent 的控制能力 */
export type AgentControl = 'pty' | 'window' | 'readonly'

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error' | 'killed'

export type SessionMode = 'pty' | 'structured' | 'imported' | 'window'

export interface AgentDiscoverSource {
  globs: string[]
  parser?: string
  /** 配套只读的伴随文件模式（导入器在主文件旁额外打开，需与主文件一起进入读取范围披露） */
  companionGlobs?: string[]
}

export interface AgentInstallHints {
  /** 出现即认为已安装的目录（支持 %APPDATA% / %USERPROFILE% 等变量） */
  appDataDirs: string[]
  /** 注册表 Uninstall 项名称匹配 */
  registryNames: string[]
  /** 已知可执行文件绝对路径 */
  appPaths: string[]
}

export interface AgentWindowHints {
  titlePatterns: string[]
  processNames: string[]
}

/**
 * 安装方式（只用于展示，不决定任何自动行为）
 *
 * 产品硬约束：本应用**不自动下载、不自动执行任何第三方软件**，
 * 这里只是把官方文档里的装法抄给用户看，命令由用户自己复制到终端里跑。
 */
export type InstallMethod = 'npm' | 'installer' | 'download' | 'unknown'

/** 一条可复制的安装命令 */
export interface AgentInstallCommand {
  /** 这条命令做什么（中文说明） */
  label: string
  /** 可直接复制粘贴的一行命令 */
  command: string
}

/**
 * 某个 Agent 的安装指引（产品内「安装指引」页的数据来源）。
 *
 * 内容以官方文档为准；核对不到时只给官方链接并把 verified 标成 false，
 * 界面必须把「未验证」显示出来，不能把没核对过的命令当成事实给用户。
 */
export interface AgentInstallGuide {
  /** 对应的 Agent id */
  agentId: string
  /** 官方安装 / 下载说明页；找不到可靠官方页时为 null */
  officialUrl: string | null
  /** 官方页面标题或站点名 */
  officialUrlLabel?: string
  /** 安装方式 */
  method: InstallMethod
  /** 可复制的安装命令；空数组表示命令未核对过 */
  commands: AgentInstallCommand[]
  /** npm 全局包名（官方文档明确是 npm 安装时才有） */
  npmPackage?: string
  /** 是否已按官方文档核对过命令与链接 */
  verified: boolean
  /** 核对日期（YYYY-MM-DD），verified 为 true 时必填 */
  verifiedAt?: string
  /** 这条指引的出处：命令与链接是从哪个官方页面读到的（方便下一个人复核） */
  evidence?: string
  /** 备注：前置条件、Windows 注意事项等 */
  notes?: string
}

export interface AgentManifest {
  id: string
  name: string
  kind: AgentKind
  control: AgentControl
  executables: string[]
  versionArgs: string[]
  spawn: {
    args: string[]
    env: Record<string, string>
  }
  capabilities: string[]
  discover: AgentDiscoverSource[]
  home: string[]
  installHints: AgentInstallHints
  window?: AgentWindowHints
  /** Microsoft Store / MSIX 包形态：包名与包内 Application；真实 exe 由主进程解析 */
  msix?: AgentMsixHints
  description?: string
}

/** 运行期探测结果 */
export interface AgentRuntime extends AgentManifest {
  resolvedPath: string | null
  resolvedVersion: string | null
  available: boolean
  detectedVia: 'path' | 'appdata' | 'registry' | 'msix' | 'none'
  note?: string
  /** 包形态解析结果（真实 exe 与包激活用 AUMID）；非包形态为 null */
  msixTarget?: MsixTarget | null
}

export interface WorkspaceRecord {
  id: string
  name: string
  path: string
  isGit: boolean
  createdAt: number
  lastOpenedAt: number
}

/** 活动时间线事件类型：会话生命周期 / 进程 / 窗口 / 文件改动 */
export type ActivityKind = 'session' | 'process' | 'window' | 'file' | 'error'

export type ChangeFileStatus = 'added' | 'modified' | 'deleted' | 'renamed'
export type ChangeReviewStatus = 'pending' | 'accepted' | 'reverted'

export interface ChangeHunk {
  index: number
  header: string
  additions: number
  deletions: number
  status: ChangeReviewStatus
}

/** 单个文件的改动（patch 为 unified diff 片段） */
export interface ChangeFile {
  id: number
  changeSetId: string
  path: string
  oldPath: string | null
  status: ChangeFileStatus
  additions: number
  deletions: number
  patch: string | null
  hunks: ChangeHunk[]
  reviewed: ChangeReviewStatus
  updatedAt: number
}

/** 一次会话产生的改动集合 */
export interface ChangeSet {
  id: string
  sessionId: string | null
  archiveSessionId: string | null
  agentId: string
  workspaceId: string | null
  sessionTitle: string
  repoRoot: string
  cwd: string
  source: 'git' | 'snapshot' | 'workbuddy' | 'archive'
  baseRef: string | null
  createdAt: number
  lastActiveAt: number
  filesCount: number
  additions: number
  deletions: number
}

export interface ChangeSetDetail {
  set: ChangeSet
  files: ChangeFile[]
}

export type GitChangeKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'

export interface GitFileEntry {
  path: string
  oldPath: string | null
  kind: GitChangeKind
  code: string
  additions: number
  deletions: number
}

/** 工作区相对 HEAD 的真实 Git 状态（Git 标签页） */
export interface GitStatus {
  repoRoot: string
  branch: string
  files: GitFileEntry[]
  additions: number
  deletions: number
}

export interface GitFileDiff {
  path: string
  patch: string | null
  additions: number
  deletions: number
  binary: boolean
}

export interface GitCommitResult {
  ok: boolean
  hash: string | null
  summary: string
}

/**
 * 允许操作的本机 Git 仓库。
 * id 由主进程按已登记路径派生，渲染层只持有 id —— 不能自行指定路径。
 */
export interface GitRepo {
  id: string
  path: string
  name: string
}

export interface ActivityEvent {
  id: number
  ts: number
  kind: ActivityKind
  sessionId: string
  sessionTitle: string
  agentId: string
  message: string
  detail: string | null
}

export interface SessionRecord {
  id: string
  agentId: string
  /** CLI 会话关联的工作区 id；独立 GUI 工具会话为 null */
  workspaceId: string | null
  title: string
  mode: SessionMode
  status: SessionStatus
  cwd: string
  argv: string[]
  createdAt: number
  startedAt: number | null
  /** 进程退出时间 */
  endedAt: number | null
  /** 收尾完成时间：进程退出后，改动 / diff / 归档等副作用处理完才算 settled */
  settledAt: number | null
  exitCode: number | null
  lastActiveAt: number
  /** GUI / CLI 进程 PID；窗口会话用于进程监护 */
  pid: number | null
  /** GUI 窗口句柄；由 bridge 的 window.find 填充 */
  hwnd: number | null
  windowTitle: string | null
  /** 进入 waiting 的时间；非等待态为 null */
  waitingSince: number | null
  /** 等待原因：「需要确认」/「需要授权」/「长时间无输出」 */
  waitingReason: string | null
  /**
   * 关联的归档会话 id。
   * live 会话与 Agent 自己落盘的历史文件对应上后填这里，
   * 让「正在跑的那条」和「归档里的那条」合并成同一份记录。
   */
  archiveSessionId: string | null
}

/** 终端外观偏好（持久化在 settings 表） */
export interface TerminalPrefs {
  fontFamily: string
  fontSize: number
  fontWeight: number
  lineHeight: number
  cursorBlink: boolean
}

export const TERMINAL_FONT_CHOICES = [
  { id: 'JetBrains Mono Variable', label: 'JetBrains Mono' },
  { id: 'Cascadia Code Variable', label: 'Cascadia Code' },
  { id: 'Consolas', label: 'Consolas' }
] as const

export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = {
  fontFamily: 'JetBrains Mono Variable',
  fontSize: 15,
  fontWeight: 400,
  lineHeight: 1.3,
  cursorBlink: true
}

/** 通知偏好：会话状态变化时是否打扰用户 */
export interface NotificationPrefs {
  /** 总开关 */
  enabled: boolean
  /** 会话进入等待（需要确认）时通知 */
  onWaiting: boolean
  /** 会话正常结束时通知 */
  onFinished: boolean
  /** 会话异常退出时通知 */
  onError: boolean
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enabled: true,
  onWaiting: true,
  onFinished: false,
  onError: true
}

/** 应用外观：跟随系统 / 浅色 / 深色 */
export type AppearanceMode = 'system' | 'light' | 'dark'

export const APPEARANCE_CHOICES = [
  { id: 'system', label: '跟随系统', hint: '随系统深浅色自动切换' },
  { id: 'light', label: '浅色', hint: '始终使用浅色外观' },
  { id: 'dark', label: '深色', hint: '始终使用深色外观' }
] as const satisfies ReadonlyArray<{
  id: AppearanceMode
  label: string
  hint: string
}>

export const DEFAULT_APPEARANCE: AppearanceMode = 'system'

export interface AppInfo {
  bridge: BridgeStatusEvent | null
  version: string
  electron: string
  node: string
  chrome: string
  platform: string
  dataDir: string
}

/**
 * 自动更新通道：
 * - stable     正式版，参与自动更新
 * - prerelease 预发布版（版本号带 -beta / -rc 等），不参与自动更新
 * - dev        开发模式（未打包），不参与自动更新
 */
export type UpdateChannel = 'stable' | 'prerelease' | 'dev'

/** 自动更新状态（主进程 → 渲染层） */
export interface UpdateState {
  /** 用户是否开启自动更新（设置页开关） */
  enabled: boolean
  /** 当前构建是否具备自动更新能力（已打包 + 正式版通道） */
  supported: boolean
  channel: UpdateChannel
  currentVersion: string
  /** 打包时是否配置了更新源（apps/desktop/update-feed.json 填了 url） */
  feedConfigured: boolean
  /** 最近一次检查时间（ISO 字符串），从未检查过为 null */
  lastCheckedAt: string | null
  /** 最近一次结果说明（面向用户的短句） */
  lastMessage: string | null
  /** 最近一次错误（失败时可回退，当前版本继续可用） */
  lastError: string | null
}

export interface PtyDataEvent {
  sessionId: string
  data: string
}

export interface PtyExitEvent {
  sessionId: string
  exitCode: number
}

/** 会话变更的定向推送载荷；为空时调用方应回退到全量刷新 */
export interface SessionsChangedEvent {
  sessionId?: string
  workspaceId?: string
  removedId?: string
}

/** 会话回放数据：原始流带几何信息，另有纯文本快照兜底 */
export interface SessionScrollback {
  raw: string
  cols: number | null
  rows: number | null
  transcript: string | null
}

export interface TranscriptInput {
  sessionId: string
  text: string
  cols: number
  rows: number
}

/** 统一事件（M2 起使用） */
export type EventType =
  | 'message'
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'file_edit'
  | 'command'
  | 'approval'
  | 'token_usage'
  | 'error'
  | 'raw'

export interface SessionEvent {
  id: string
  sessionId: string
  seq: number
  ts: number
  type: EventType
  payloadRaw: unknown
  source: string
}

/* ------------------------------------------------------------------ */
/* zod schemas —— 用于校验外部输入与 JSON manifest                      */
/* ------------------------------------------------------------------ */

export const agentDiscoverSourceSchema = z.object({
  globs: z.array(z.string()),
  parser: z.string().optional(),
  companionGlobs: z.array(z.string()).optional()
})

export const agentManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(['cli', 'gui', 'extension']),
  control: z.enum(['pty', 'window', 'readonly']),
  executables: z.array(z.string()).default([]),
  versionArgs: z.array(z.string()).default(['--version']),
  spawn: z
    .object({
      args: z.array(z.string()).default([]),
      env: z.record(z.string(), z.string()).default({})
    })
    .default({ args: [], env: {} }),
  capabilities: z.array(z.string()).default([]),
  discover: z.array(agentDiscoverSourceSchema).default([]),
  home: z.array(z.string()).default([]),
  installHints: z
    .object({
      appDataDirs: z.array(z.string()).default([]),
      registryNames: z.array(z.string()).default([]),
      appPaths: z.array(z.string()).default([])
    })
    .default({ appDataDirs: [], registryNames: [], appPaths: [] }),
  window: z
    .object({
      titlePatterns: z.array(z.string()).default([]),
      processNames: z.array(z.string()).default([])
    })
    .optional(),
  msix: z
    .object({
      packageNames: z.array(z.string()).default([]),
      appId: z.string().optional(),
      packageFamilyNames: z.array(z.string()).default([])
    })
    .optional(),
  description: z.string().optional()
})

export const agentInstallCommandSchema = z.object({
  label: z.string().min(1),
  command: z.string().min(1)
})

export const agentInstallGuideSchema = z.object({
  agentId: z.string().min(1),
  officialUrl: z.string().url().nullable(),
  officialUrlLabel: z.string().optional(),
  method: z.enum(['npm', 'installer', 'download', 'unknown']).default('unknown'),
  commands: z.array(agentInstallCommandSchema).default([]),
  npmPackage: z.string().optional(),
  verified: z.boolean().default(false),
  verifiedAt: z.string().optional(),
  evidence: z.string().optional(),
  notes: z.string().optional()
})

export type AgentManifestInput = z.input<typeof agentManifestSchema>

/** 诊断包导出结果（主进程生成，渲染层展示） */
export interface DiagnosticsBundleResult {
  /** zip 文件的绝对路径 */
  path: string
  /** 打包进去的文件数 */
  files: number
  /** zip 字节数 */
  bytes: number
  /** 生成时间（ISO） */
  createdAt: string
}
