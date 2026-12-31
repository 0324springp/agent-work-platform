/**
 * 三档能力模型 + 通道能力登记表（单一数据源）。
 *
 * 这张表是 P1 安全模型的地基：先说清楚「每条 IPC 通道到底能做什么」，
 * 下一轮再把闸门挂到 main 侧的执行点上。本轮只登记，不执行。
 *
 * 三档语义
 * --------
 * read       只读取状态。副作用为零：不改磁盘、不改数据库、不动进程。
 * write      改变应用自身状态，或在工作区里产生增量内容。
 *            副作用局部且可恢复：写设置、写会话记录、写终端输入、
 *            写变更审阅状态。**不覆盖既有文件、不终止进程、不拉起外部程序。**
 * destructive 可能造成不可逆后果，或把本机的控制权交给外部程序。
 *            满足下面任意一条即算 destructive：
 *              1. 删除或覆盖工作区内的文件（含把基线写回磁盘）；
 *              2. 终止进程 / 进程树；
 *              3. git 写操作（commit / revert / reset / checkout 等）；
 *              4. 向任意路径写文件（含工作区之外的路径）；
 *              5. 读取工作区之外的路径（尤其是别的 App 的私有数据目录）；
 *              6. 启动或嵌入第三方进程 / 窗口（等于交出本机执行权）。
 *
 * 为什么要单列「启动第三方进程」：Agent 是用户自己装的第三方程序，
 * 一旦被拉起，它就以当前用户的权限读写整块硬盘。
 * 应用层再怎么设闸门，也拦不住已经跑起来的 Agent —— 这是产品固有边界，
 * 详见 docs/SECURITY-MODEL.md「拦不住的部分」。
 *
 * 登记规则
 * --------
 * 1. packages/core/src/ipc.ts 里每一条通道常量都必须在这里出现，
 *    tests/capabilities.test.ts 有完整性断言，新增通道漏登记会直接测试失败。
 * 2. registered 表示这条通道在主进程侧真的被注册 / 引用。
 *    目前唯一没有引用的是 archive:import-for-session（常量已定义但 main 未注册），
 *    这是已知死通道，本轮只登记不修。
 *
 * 3. 本轮（P1 第二轮）按产品决定调整了四条通道的档位：
 *    sessions:start / sessions:restart / sessions:relaunch / activity:clear
 *    → write。理由是「用户显式点击启动 / 清空，视为明确意图」。
 *    改动集中在这一处登记表里，后续要改回去也是改这一处。
 * 3. pathArgs 声明该通道的哪些参数承载磁盘路径，以及它们怎么解释。
 *    危险操作判定器（operations.ts）靠这份声明做参数级检查。
 */

import { IPC } from './ipc'

/** 三档能力等级 */
export type CapabilityLevel = 'read' | 'write' | 'destructive'

/** 等级顺序，从弱到强 */
export const CAPABILITY_LEVELS: readonly CapabilityLevel[] = ['read', 'write', 'destructive']

/** 等级强弱（用于取更高的一档） */
export const CAPABILITY_RANK: Readonly<Record<CapabilityLevel, number>> = {
  read: 0,
  write: 1,
  destructive: 2
}

/** 通道参数里的路径怎么解释 */
export type PathArgumentScope =
  /** 建立一个新的根（登记工作区）——不与既有根比较 */
  | 'workspace-root'
  /** 相对工作区根 */
  | 'workspace-relative'
  /** 相对 git 仓库根 */
  | 'repo-relative'
  /** 绝对路径，必须落在允许的根内 */
  | 'absolute'

/** 路径会被怎么使用 */
export type PathAccess = 'read' | 'write' | 'delete'

export interface PathArgumentSpec {
  /** 参数名 */
  name: string
  /** 路径语义 */
  scope: PathArgumentScope
  /** 访问方式 */
  access: PathAccess
  /** 说明 */
  description: string
}

export interface ChannelDefinition {
  /** 通道名，与 IPC 常量表的字符串值一致 */
  channel: string
  /** 能力等级 */
  capability: CapabilityLevel
  /** 判定理由 */
  reason: string
  /** 主进程侧是否真的注册 / 引用了这条通道 */
  registered: boolean
  /** 该通道里承载磁盘路径的参数 */
  pathArgs?: PathArgumentSpec[]
}

const REGISTRY: ChannelDefinition[] = [
  /* ---------------------------------- app --------------------------------- */
  {
    channel: IPC.appPing,
    capability: 'read',
    reason: '心跳探测，不触碰磁盘与进程',
    registered: true
  },
  {
    channel: IPC.appInfo,
    capability: 'read',
    reason: '只读取版本号与数据目录位置',
    registered: true
  },
  {
    channel: IPC.appCheckUpdate,
    capability: 'write',
    reason: '下载更新包并写入应用数据目录，不触碰工作区',
    registered: true
  },

  /* -------------------------------- agents -------------------------------- */
  {
    channel: IPC.agentsList,
    capability: 'read',
    reason: '读取已探测到的 Agent 清单',
    registered: true
  },
  {
    channel: IPC.agentsRefresh,
    capability: 'write',
    reason: '扫描安装位置并把探测缓存写入应用数据目录',
    registered: true
  },

  /* ------------------------------ workspaces ------------------------------ */
  {
    channel: IPC.workspacesList,
    capability: 'read',
    reason: '读取已登记的工作区列表',
    registered: true
  },
  {
    channel: IPC.workspacesCreate,
    capability: 'write',
    reason: '登记一个新工作区根；这条通道本身就是「建立根」的动作，不与既有根比较',
    registered: true,
    pathArgs: [
      {
        name: 'path',
        scope: 'workspace-root',
        access: 'write',
        description: '用户指定的工作区目录，必须是绝对路径'
      }
    ]
  },
  {
    channel: IPC.workspacesPick,
    capability: 'write',
    reason: '弹出系统目录选择框并登记工作区；选择框本身由系统托管',
    registered: true
  },
  {
    channel: IPC.workspacesRemove,
    capability: 'destructive',
    reason: '停掉该工作区下所有会话进程并删除会话文件（删除 + 终止进程）',
    registered: true
  },
  {
    channel: IPC.workspacesReveal,
    capability: 'read',
    reason: '在资源管理器里打开工作区目录；只做展示，不写入',
    registered: true
  },

  /* -------------------------------- sessions ------------------------------- */
  {
    channel: IPC.sessionsList,
    capability: 'read',
    reason: '读取会话列表',
    registered: true
  },
  {
    channel: IPC.sessionsGet,
    capability: 'read',
    reason: '按 id 读取单个会话',
    registered: true
  },
  {
    channel: IPC.sessionsCreate,
    capability: 'write',
    reason: '写一条会话记录，此时还没有拉起任何进程',
    registered: true
  },
  {
    channel: IPC.sessionsStart,
    capability: 'write',
    reason:
      '拉起第三方 Agent 进程或窗口；本轮按产品决定降为 write——用户显式点击启动，视为明确意图（放宽了 §1.1 第 6 条对这三条通道的适用）',
    registered: true
  },
  {
    channel: IPC.sessionsStop,
    capability: 'destructive',
    reason: '强制结束会话进程树',
    registered: true
  },
  {
    channel: IPC.sessionsRestart,
    capability: 'write',
    reason: '结束进程并重新拉起第三方 Agent；用户显式点击重启，视为明确意图',
    registered: true
  },
  {
    channel: IPC.sessionsRelaunch,
    capability: 'write',
    reason: '强杀第三方 GUI 进程并用新参数重新拉起；用户显式点击重启应用，视为明确意图',
    registered: true
  },
  {
    channel: IPC.sessionsRemove,
    capability: 'destructive',
    reason: '结束进程、删除会话文件与该会话的变更记录',
    registered: true
  },
  {
    channel: IPC.sessionsRename,
    capability: 'write',
    reason: '只改会话标题',
    registered: true
  },
  {
    channel: IPC.sessionsFocusWindow,
    capability: 'read',
    reason: '把已存在的第三方窗口置前，不注入输入',
    registered: true
  },
  {
    channel: IPC.sessionsThumbBind,
    capability: 'write',
    reason: '创建缩略图窗口并绑定到第三方窗口，不注入输入',
    registered: true
  },
  {
    channel: IPC.sessionsThumbUpdate,
    capability: 'write',
    reason: '更新缩略图窗口的位置与尺寸',
    registered: true
  },
  {
    channel: IPC.sessionsThumbUnbind,
    capability: 'write',
    reason: '解除缩略图绑定',
    registered: true
  },
  {
    channel: IPC.sessionsEmbedStart,
    capability: 'destructive',
    reason: '把第三方窗口嵌入本应用窗口（启动 / 嵌入第三方窗口）',
    registered: true
  },
  {
    channel: IPC.sessionsEmbedUpdate,
    capability: 'write',
    reason: '移动 / 缩放已嵌入的窗口，不新建窗口',
    registered: true
  },
  {
    channel: IPC.sessionsEmbedDetach,
    capability: 'write',
    reason: '解除窗口嵌入',
    registered: true
  },
  {
    channel: IPC.sessionsEmbedVisible,
    capability: 'write',
    reason: '显示 / 隐藏已嵌入的窗口',
    registered: true
  },
  {
    channel: IPC.embedSetAppOverlay,
    capability: 'write',
    reason: '应用内浮层（设置面板等）开关：调整已嵌入窗口的层级与显隐；不触碰磁盘与进程',
    registered: true
  },
  {
    channel: IPC.sessionsScrollback,
    capability: 'read',
    reason: '读取会话的终端回滚缓冲',
    registered: true
  },
  {
    channel: IPC.sessionsSaveTranscript,
    capability: 'write',
    reason: '把终端纯文本快照写到应用数据目录，不碰工作区',
    registered: true
  },

  /* ---------------------------------- pty ---------------------------------- */
  {
    channel: IPC.ptyWrite,
    capability: 'write',
    reason: '向已在运行的 Agent 进程写输入；不新起进程，但内容由 Agent 自行解释',
    registered: true
  },
  {
    channel: IPC.ptyResize,
    capability: 'write',
    reason: '调整终端尺寸',
    registered: true
  },

  /* -------------------------------- settings ------------------------------- */
  {
    channel: IPC.settingsGetTerminal,
    capability: 'read',
    reason: '读取终端偏好设置',
    registered: true
  },
  {
    channel: IPC.settingsSetTerminal,
    capability: 'write',
    reason: '写终端偏好设置',
    registered: true
  },
  {
    channel: IPC.settingsGetAppearance,
    capability: 'read',
    reason: '读取外观设置',
    registered: true
  },
  {
    channel: IPC.settingsSetAppearance,
    capability: 'write',
    reason: '写外观设置',
    registered: true
  },
  {
    channel: IPC.settingsGetLaunchAtLogin,
    capability: 'read',
    reason: '读取开机自启设置',
    registered: true
  },
  {
    channel: IPC.settingsSetLaunchAtLogin,
    capability: 'write',
    reason: '写开机自启设置（会改注册表启动项）',
    registered: true
  },
  {
    channel: IPC.settingsGetNotifications,
    capability: 'read',
    reason: '读取通知设置',
    registered: true
  },
  {
    channel: IPC.settingsSetNotifications,
    capability: 'write',
    reason: '写通知设置',
    registered: true
  },
  {
    channel: IPC.settingsGetAutoUpdate,
    capability: 'read',
    reason: '读取自动更新状态',
    registered: true
  },
  {
    channel: IPC.settingsSetAutoUpdate,
    capability: 'write',
    reason: '写自动更新开关',
    registered: true
  },
  {
    channel: IPC.settingsGetArchiveEnabled,
    capability: 'read',
    reason: '读归档开关（首次运行隐私告知的选择）',
    registered: true
  },
  {
    channel: IPC.settingsSetArchiveEnabled,
    capability: 'write',
    reason: '写归档开关；关闭会清空已导入的归档数据',
    registered: true
  },

  /* -------------------------------- archive -------------------------------- */
  {
    channel: IPC.archiveImport,
    capability: 'destructive',
    reason: '扫描并读取其他 Agent 在工作区之外的私有数据目录',
    registered: true
  },
  {
    channel: IPC.archiveStatus,
    capability: 'read',
    reason: '读取归档导入状态',
    registered: true
  },
  {
    channel: IPC.archiveSessions,
    capability: 'read',
    reason: '读取归档会话列表',
    registered: true
  },
  {
    channel: IPC.archiveEvents,
    capability: 'read',
    reason: '读取归档事件',
    registered: true
  },
  {
    channel: IPC.archiveSearch,
    capability: 'read',
    reason: '全文检索归档内容',
    registered: true
  },
  {
    channel: IPC.archiveStats,
    capability: 'read',
    reason: '读取归档统计',
    registered: true
  },
  {
    channel: IPC.archiveRemove,
    capability: 'destructive',
    reason: '删除归档会话及其事件，不可恢复',
    registered: true
  },
  {
    channel: IPC.archiveLinkSession,
    capability: 'write',
    reason: '建立 live 会话与归档会话的关联',
    registered: true
  },
  {
    channel: IPC.archiveUnlinkSession,
    capability: 'write',
    reason: '解除 live 会话与归档会话的关联',
    registered: true
  },
  {
    channel: IPC.archiveImportForSession,
    capability: 'destructive',
    reason:
      '常量已定义但主进程从未注册（已知死通道）；一旦接上就会读取工作区之外的 Agent 私有数据',
    registered: false
  },

  /* -------------------------------- history -------------------------------- */
  {
    channel: IPC.historyList,
    capability: 'read',
    reason: '读取统一历史列表',
    registered: true
  },
  {
    channel: IPC.historyEvents,
    capability: 'read',
    reason: '读取统一历史事件',
    registered: true
  },

  /* -------------------------------- activity ------------------------------- */
  {
    channel: IPC.activityList,
    capability: 'read',
    reason: '读取活动记录',
    registered: true
  },
  {
    channel: IPC.activityClear,
    capability: 'write',
    reason: '清空活动记录不可恢复，但用户显式点击清空，视为明确意图；本轮按产品决定降为 write',
    registered: true
  },

  /* -------------------------------- changes -------------------------------- */
  {
    channel: IPC.changesList,
    capability: 'read',
    reason: '读取改动集合列表',
    registered: true
  },
  {
    channel: IPC.changesGet,
    capability: 'read',
    reason: '读取改动集合详情',
    registered: true
  },
  {
    channel: IPC.changesRefresh,
    capability: 'write',
    reason: '重新采集工作区差异并写入改动集合快照；只读工作区，不改工作区',
    registered: true
  },
  {
    channel: IPC.changesAcceptFile,
    capability: 'destructive',
    reason:
      '本身只写审阅状态、不直接写盘，但语义后果是「让 Agent 已经写下的改动留在磁盘上」，按破坏性处理',
    registered: true
  },
  {
    channel: IPC.changesRevertFile,
    capability: 'destructive',
    reason: '把基线内容写回工作区文件，或删除会话期间新增的文件',
    registered: true
  },
  {
    channel: IPC.changesAcceptHunk,
    capability: 'destructive',
    reason: '同 accept-file：保留 Agent 已写入磁盘的 hunk 内容',
    registered: true
  },
  {
    channel: IPC.changesRevertHunk,
    capability: 'destructive',
    reason: '把 hunk 反向写回工作区文件',
    registered: true
  },

  /* ----------------------------------- git ---------------------------------- */
  {
    channel: IPC.gitRepos,
    capability: 'read',
    reason: '读取主进程推导出来的仓库白名单',
    registered: true
  },
  {
    channel: IPC.gitStatus,
    capability: 'read',
    reason: '读取仓库状态；仓库路径由主进程按 repoId 反查，渲染层给不了任意路径',
    registered: true
  },
  {
    channel: IPC.gitDiff,
    capability: 'read',
    reason: '读取单个文件的 diff；路径相对仓库根，必须落在仓库内',
    registered: true,
    pathArgs: [
      {
        name: 'path',
        scope: 'repo-relative',
        access: 'read',
        description: '相对仓库根的文件路径'
      }
    ]
  },
  {
    channel: IPC.gitCommit,
    capability: 'destructive',
    reason: 'git add -A + commit：写入仓库历史，不可轻易撤销',
    registered: true
  },
  {
    channel: IPC.gitRevertFile,
    capability: 'destructive',
    reason: 'git checkout 覆盖工作区文件',
    registered: true,
    pathArgs: [
      {
        name: 'path',
        scope: 'repo-relative',
        access: 'write',
        description: '相对仓库根的文件路径'
      }
    ]
  },

  /* -------------------------------- security -------------------------------- */

  {
    channel: IPC.securityGetSettings,
    capability: 'read',
    reason: '读取能力闸门的开关状态',
    registered: true
  },
  {
    channel: IPC.securitySetSettings,
    capability: 'write',
    reason: '修改能力闸门的开关状态（只改设置，不改任何既有数据）',
    registered: true
  },
  {
    channel: IPC.securityExportDiagnostics,
    capability: 'write',
    reason: '在应用数据目录下生成本地诊断包 zip；只写自己的数据目录',
    registered: true
  },
  {
    channel: IPC.securityRevealDiagnostics,
    capability: 'write',
    reason: '在文件管理器里定位诊断包（会拉起 explorer.exe）',
    registered: true
  },
  {
    channel: IPC.securityApprove,
    capability: 'write',
    reason: '确认一次破坏性操作；主进程校验挑战令牌，令牌不匹配直接拒绝',
    registered: true
  },

  /* --------------------------------- events -------------------------------- */
  {
    channel: IPC.evtPtyData,
    capability: 'read',
    reason: '主进程 → 渲染层的终端输出事件',
    registered: true
  },
  {
    channel: IPC.evtPtyExit,
    capability: 'read',
    reason: '主进程 → 渲染层的进程退出事件',
    registered: true
  },
  {
    channel: IPC.evtSessionsChanged,
    capability: 'read',
    reason: '主进程 → 渲染层的会话变化事件',
    registered: true
  },
  {
    channel: IPC.evtArchiveChanged,
    capability: 'read',
    reason: '主进程 → 渲染层的归档变化事件',
    registered: true
  },
  {
    channel: IPC.evtArchiveProgress,
    capability: 'read',
    reason: '主进程 → 渲染层的归档进度事件',
    registered: true
  },
  {
    channel: IPC.evtActivityNew,
    capability: 'read',
    reason: '主进程 → 渲染层的活动事件',
    registered: true
  },
  {
    channel: IPC.evtChangesChanged,
    capability: 'read',
    reason: '主进程 → 渲染层的改动变化事件',
    registered: true
  },
  {
    channel: IPC.evtSessionWaiting,
    capability: 'read',
    reason: '主进程 → 渲染层的等待状态事件',
    registered: true
  },
  {
    channel: IPC.evtNotification,
    capability: 'read',
    reason: '主进程 → 渲染层的系统通知事件',
    registered: true
  },
  {
    channel: IPC.evtUpdate,
    capability: 'read',
    reason: '主进程 → 渲染层的更新状态事件',
    registered: true
  },
  {
    channel: IPC.evtEmbedLost,
    capability: 'read',
    reason: '主进程 → 渲染层的窗口嵌入丢失事件',
    registered: true
  },
  {
    channel: IPC.evtEmbedHint,
    capability: 'read',
    reason: '主进程 → 渲染层的窗口嵌入提示事件',
    registered: true
  },

  /* ---------------------------- native-agent ------------------------------ */
  {
    channel: IPC.nativeAgentListThreads,
    capability: 'read',
    reason: '读取本地原生 Agent 会话索引列表',
    registered: true
  },
  {
    channel: IPC.nativeAgentCreateThread,
    capability: 'write',
    reason: '创建本地原生 Agent 会话索引与 JSONL 会话文件',
    registered: true,
    pathArgs: [
      {
        name: 'cwd',
        scope: 'workspace-root',
        access: 'write',
        description: '可选工作区目录，缺省使用应用私有目录'
      }
    ]
  },
  {
    channel: IPC.nativeAgentOpenThread,
    capability: 'read',
    reason: '打开并恢复指定本地原生 Agent 会话',
    registered: true
  },
  {
    channel: IPC.nativeAgentDeleteThread,
    capability: 'destructive',
    reason: '删除本地原生 Agent 会话索引及其 JSONL 文件',
    registered: true
  },
  {
    channel: IPC.nativeAgentRenameThread,
    capability: 'write',
    reason: '重命名本地原生 Agent 会话标题',
    registered: true
  },
  {
    channel: IPC.nativeAgentSendPrompt,
    capability: 'write',
    reason: '向本地 pi AgentSession 发送消息，可能触发模型推理与经审批的本地工具执行',
    registered: true
  },
  {
    channel: IPC.nativeAgentAbort,
    capability: 'write',
    reason: '中止当前原生 Agent 回合生成',
    registered: true
  },
  {
    channel: IPC.nativeAgentRespondApproval,
    capability: 'write',
    reason: '返回用户对原生 Agent 工具调用的审批决定',
    registered: true
  },
  {
    channel: IPC.nativeAgentListModels,
    capability: 'read',
    reason: '读取已配置的 BYOK 模型列表',
    registered: true
  },
  {
    channel: IPC.nativeAgentListByokConfigs,
    capability: 'read',
    reason: '读取已保存的 BYOK 服务配置（API Key 已掩码）',
    registered: true
  },
  {
    channel: IPC.nativeAgentSaveByokConfig,
    capability: 'write',
    reason: '使用 safeStorage 加密保存 BYOK 服务配置与 API Key',
    registered: true
  },
  {
    channel: IPC.nativeAgentDeleteByokConfig,
    capability: 'destructive',
    reason: '删除已保存的 BYOK 服务配置及其 API Key',
    registered: true
  },
  {
    channel: IPC.nativeAgentTestByokConnection,
    capability: 'read',
    reason: '向用户指定的 OpenAI-compatible 端点发送 /models 连通性探测请求',
    registered: true
  },
  {
    channel: IPC.nativeAgentPickFolder,
    capability: 'read',
    reason: '弹出系统目录选择框选择 Agent 工作目录',
    registered: true
  },
  {
    channel: IPC.nativeAgentGetGitBranch,
    capability: 'read',
    reason: '读取选定工作目录的 .git/HEAD 获取当前分支名',
    registered: true
  },
  {
    channel: IPC.nativeAgentSetPermissionMode,
    capability: 'write',
    reason: '切换当前原生 Agent 会话的工具权限模式（默认审批 / 完全放行）',
    registered: true
  },
  {
    channel: IPC.nativeAgentListSshHosts,
    capability: 'read',
    reason: '读取已保存的 SSH 主机配置列表（不含密码明文）',
    registered: true
  },
  {
    channel: IPC.nativeAgentSaveSshHost,
    capability: 'write',
    reason: '使用 safeStorage 加密保存 SSH 主机配置',
    registered: true
  },
  {
    channel: IPC.nativeAgentDeleteSshHost,
    capability: 'destructive',
    reason: '删除已保存的 SSH 主机配置',
    registered: true
  },
  {
    channel: IPC.nativeAgentListFiles,
    capability: 'read',
    reason: '列出指定工作目录下的文件/目录用于 @ 提及补全',
    registered: true
  },
  {
    channel: IPC.nativeAgentCompact,
    capability: 'write',
    reason: '触发当前原生 Agent 会话的上下文压缩',
    registered: true
  },
  {
    channel: IPC.nativeAgentRevealFolder,
    capability: 'read',
    reason: '在系统文件管理器中打开已知对话项目的目录',
    registered: true
  },
  {
    channel: IPC.nativeAgentGetOverview,
    capability: 'read',
    reason: '读取独立 pi-agent 配置目录下的技能、子代理、插件与 MCP 列表',
    registered: true
  },
  {
    channel: IPC.nativeAgentSaveMcpServers,
    capability: 'write',
    reason: '保存 MCP Server 配置到独立 pi-agent/mcp.json',
    registered: true
  },
  {
    channel: IPC.nativeAgentOpenConfigDir,
    capability: 'read',
    reason: '在资源管理器中打开应用私有的 pi-agent 子目录',
    registered: true
  },
  {
    channel: IPC.nativeAgentListExtensionCommands,
    capability: 'read',
    reason: '读取隔离目录 pi-agent/extensions 下已加载扩展注册的斜杠命令',
    registered: true
  },
  {
    channel: IPC.nativeAgentImportResource,
    capability: 'write',
    reason: '通过系统选择器将本地技能或插件复制到应用私有 pi-agent 目录',
    registered: true
  },
  {
    channel: IPC.nativeAgentRemoveResource,
    capability: 'destructive',
    reason: '从应用私有 pi-agent 目录删除指定技能、子代理或插件',
    registered: true
  },
  {
    channel: IPC.nativeAgentGetUseGlobalDir,
    capability: 'read',
    reason: '读取是否使用本机 ~/.pi/agent 共享配置（与 Magpie 互通）',
    registered: true
  },
  {
    channel: IPC.nativeAgentSetUseGlobalDir,
    capability: 'write',
    reason: '切换是否使用本机 ~/.pi/agent 共享配置目录',
    registered: true
  },
  {
    channel: IPC.evtNativeAgentEvent,
    capability: 'read',
    reason: '主进程 → 渲染层的原生 Agent 流式事件',
    registered: true
  },
  {
    channel: IPC.evtNativeAgentApproval,
    capability: 'read',
    reason: '主进程 → 渲染层的原生 Agent 工具审批请求事件',
    registered: true
  }
]

/** 全部通道登记（数组形态，顺序与 IPC 常量表一致） */
export const CAPABILITY_DEFINITIONS: readonly ChannelDefinition[] = Object.freeze(REGISTRY)

/** 通道名 → 登记（单一数据源，main 侧按通道名查询用这张表） */
export const CAPABILITY_REGISTRY: ReadonlyMap<string, ChannelDefinition> = new Map(
  REGISTRY.map((item) => [item.channel, Object.freeze({ ...item })])
)

/** 通道总数 */
export const CAPABILITY_CHANNEL_COUNT = CAPABILITY_REGISTRY.size

/** 按通道名查登记；未登记返回 null */
export function capabilityOf(channel: string): ChannelDefinition | null {
  return CAPABILITY_REGISTRY.get(channel) ?? null
}

/** 按通道名查能力等级；未登记返回 null */
export function capabilityLevelOf(channel: string): CapabilityLevel | null {
  return CAPABILITY_REGISTRY.get(channel)?.capability ?? null
}

/** 这条通道在主进程侧是否真的被注册 / 引用 */
export function isRegisteredChannel(channel: string): boolean {
  return CAPABILITY_REGISTRY.get(channel)?.registered ?? false
}

/** 列出登记（可按等级过滤） */
export function listChannelDefinitions(capability?: CapabilityLevel): ChannelDefinition[] {
  const all = [...CAPABILITY_REGISTRY.values()]
  return capability ? all.filter((item) => item.capability === capability) : all
}

/** 各档通道数量 */
export function capabilityDistribution(): Record<CapabilityLevel, number> {
  const result: Record<CapabilityLevel, number> = { read: 0, write: 0, destructive: 0 }
  for (const item of CAPABILITY_REGISTRY.values()) result[item.capability] += 1
  return result
}

/** 取两档里更强的一档 */
export function maxCapability(a: CapabilityLevel, b: CapabilityLevel): CapabilityLevel {
  return CAPABILITY_RANK[a] >= CAPABILITY_RANK[b] ? a : b
}

/** 是否属于破坏性档 */
export function isDestructive(channel: string): boolean {
  return capabilityLevelOf(channel) === 'destructive'
}
