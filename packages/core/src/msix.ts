/**
 * Microsoft Store / MSIX 包形态的 Agent 支持（纯逻辑，不碰文件系统与进程）。
 *
 * 背景（本机实测）：Store 应用在 %LOCALAPPDATA%\Microsoft\WindowsApps 下只留
 * 「应用执行别名」——一个 reparse point（Windows 11 上是 <包家族名>\ 别名.exe
 * 目录里的条目），指向受保护包目录里的真实 exe。别名不是普通可执行文件：
 *
 *   - Node 的 stat 跟随 reparse 会失败（EACCES），existsSync 直接返回 false，
 *     所以「按 exe 文件探测」这条路根本走不通；
 *   - 直接 CreateProcess 别名时，若已有实例在跑，只拿得到一个秒退的转发壳 pid，
 *     拿不到真实窗口；
 *   - 真实进程的 exe 路径与别名不是同一条路径，窗口匹配（按 exe 路径）必然落空。
 *
 * 所以包形态必须解析出**真实可执行文件路径**，并保留包激活（AUMID）作为兜底启动方式。
 */

/** manifest 里描述包形态的提示 */
export interface AgentMsixHints {
  /** Get-AppxPackage -Name 用的包名（如 OpenAI.Codex） */
  packageNames: string[]
  /** 包内 Application Id（如 App）；不填则取第一个 Windows.FullTrustApplication */
  appId?: string
  /** 期望的包家族名（如 OpenAI.Codex_2p2nqsd0c76g0）；用于核对与别名目录定位 */
  packageFamilyNames?: string[]
}

/** 包清单里的一个 Application 条目 */
export interface MsixApplication {
  id: string
  /** 相对包安装目录的可执行文件路径（如 app\ChatGPT.exe） */
  executable: string
  entryPoint?: string | null
}

/** Get-AppxPackage 查到的包信息 */
export interface MsixPackageInfo {
  name: string
  packageFullName: string
  packageFamilyName: string
  version: string
  installLocation: string
  applications: MsixApplication[]
}

/** 解析出来的包形态启动目标 */
export interface MsixTarget {
  packageName: string
  packageFamilyName: string
  version: string
  /** 受保护包目录里的真实可执行文件 */
  exePath: string
  /** 包激活用：<包家族名>!<AppId> */
  aumid: string
  installLocation: string
  /** 解析来源：appx = Get-AppxPackage；alias = 应用执行别名的链接目标 */
  source: 'appx' | 'alias'
}

/** 启动计划里的一步 */
export interface GuiLaunchStep {
  exe: string
  args: string[]
}

/** GUI 会话的启动 / 接管计划 */
export interface GuiLaunchPlan {
  /** 首选：直接启动真实可执行文件 */
  primary: GuiLaunchStep
  /** 兜底：包激活（shell:AppsFolder\<AUMID>），真实 exe 起不来时用 */
  fallback: GuiLaunchStep | null
  /** 窗口匹配用的 exe 路径：接管与重绑定都按它匹配（必须是真实 exe） */
  matchExe: string
  /** 是否包形态启动；UI 要如实标注启动形态 */
  packageLaunch: boolean
}

/** 包全名形如 OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0 */
const PACKAGE_FULL_NAME = /^([^_]+)_(.+?)_(?:x64|x86|arm64|arm)__(.+)$/

/** 包全名 → 包家族名：OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0 → OpenAI.Codex_2p2nqsd0c76g0 */
export function packageFamilyNameOf(packageFullName: string): string | null {
  const match = PACKAGE_FULL_NAME.exec(packageFullName.trim())
  if (!match) return null
  return match[1] + '_' + match[3]
}

/** 包全名 → 版本号：OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0 → 26.1215.8310.0 */
export function packageVersionOf(packageFullName: string): string | null {
  const match = PACKAGE_FULL_NAME.exec(packageFullName.trim())
  if (!match) return null
  return match[2]
}

/** 包激活用标识：<包家族名>!<AppId> */
export function buildAumid(packageFamilyName: string, appId: string): string {
  return packageFamilyName + '!' + appId
}

/** 链接目标是否落在受保护的包目录里（Store 应用执行别名的标志） */
export function isMsixPackageTarget(target: string): boolean {
  return target.replace(/\//g, '\\').toLowerCase().includes('\\windowsapps\\')
}

/**
 * 一个文件 stat 是否像一个真正的可执行文件。
 * 0 字节文件与 reparse point（应用执行别名）都不是普通可执行文件。
 */
export function isExecutableFileStats(stats: {
  size: number
  isFile: boolean
  isSymbolicLink?: boolean
}): boolean {
  if (!stats.isFile) return false
  if (stats.isSymbolicLink) return false
  return stats.size > 0
}

/** 选一个 Application：优先指定 appId，其次第一个全信任应用 */
export function selectMsixApplication(
  info: MsixPackageInfo,
  appId?: string
): MsixApplication | null {
  if (appId) {
    const hit = info.applications.find((app) => app.id === appId)
    if (hit) return hit
  }
  const fullTrust = info.applications.find((app) =>
    (app.entryPoint ?? '').includes('FullTrust')
  )
  return fullTrust ?? info.applications[0] ?? null
}

function joinPackagePath(base: string, relative: string): string {
  const head = base.replace(/[\\/]+$/, '')
  const tail = relative.replace(/^[\\/]+/, '').replace(/\//g, '\\')
  return head + '\\' + tail
}

/** 从包信息解析真实可执行文件路径（受保护包目录里的那个） */
export function resolveMsixExecutable(
  info: MsixPackageInfo,
  appId?: string
): { exePath: string; appId: string } | null {
  const app = selectMsixApplication(info, appId)
  if (!app || !app.executable) return null
  return { exePath: joinPackagePath(info.installLocation, app.executable), appId: app.id }
}

/**
 * 进程是不是在本次会话启动之前就已经存在。
 *
 * 启动器转发（launcher 转发到已运行实例）时，bridge 给到的 pid 属于
 * 「别人早就开着的那个进程」。这时会话只是接管它，不拥有它：
 * 停止会话不能把用户自己开的应用杀掉。拿不到创建时间时按「不是既有进程」处理，
 * 保持与旧行为一致。
 */
export function isProcessStartedBefore(
  createdAt: number | null | undefined,
  launchedAt: number
): boolean {
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return false
  return createdAt < launchedAt
}

/**
 * 规划 GUI 会话怎么启动。
 *
 * 普通条目：直接启动 resolvedPath。
 * 包形态：首选包内真实 exe（pid / hwnd 都能直接拿到），失败时回退包激活
 * （shell:AppsFolder\<AUMID>，启动器会秒退，随后按 matchExe 重绑定真实窗口）。
 */
export function planGuiLaunch(input: {
  resolvedPath: string | null
  spawnArgs?: string[]
  msix?: MsixTarget | null
}): GuiLaunchPlan | null {
  const args = input.spawnArgs ?? []
  const target = input.msix ?? null
  const exe = target?.exePath ?? input.resolvedPath
  if (!exe) return null
  const fallback: GuiLaunchStep | null = target
    ? { exe: 'explorer.exe', args: ['shell:AppsFolder\\' + target.aumid] }
    : null
  return {
    primary: { exe, args },
    fallback,
    matchExe: exe,
    packageLaunch: Boolean(target)
  }
}
