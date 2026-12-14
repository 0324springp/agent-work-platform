import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { IPC, type UpdateChannel, type UpdateState } from '@awp/core'
import { getSetting, setSetting } from './db/repositories'
import { createLogger } from './logger'

const log = createLogger('updater')

/* ------------------------------ 配置项 ------------------------------ */

/** 用户偏好键（settings 表）：'1' 开启 / '0' 关闭 */
const AUTO_UPDATE_KEY = 'app.autoUpdate'

/** 预发布版本号不进入自动更新通道 */
const PRERELEASE_PATTERN = /-(alpha|beta|rc|pre|next|dev|snapshot)/i

/** 启动后延迟多久做第一次检查（ms），别和首屏启动抢资源 */
const FIRST_CHECK_DELAY_MS = 15_000

/** 自动检查间隔（ms），默认 6 小时 */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/* ------------------------------ 状态 ------------------------------ */

let state: UpdateState = {
  enabled: true,
  supported: false,
  channel: 'dev',
  currentVersion: '0.0.0',
  feedConfigured: false,
  lastCheckedAt: null,
  lastMessage: null,
  lastError: null
}

let timer: NodeJS.Timeout | null = null
let initialized = false

function emit(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(IPC.evtUpdate, state)
  }
}

/** 当前自动更新状态（IPC 用） */
export function getUpdateState(): UpdateState {
  return { ...state }
}

function patch(next: Partial<UpdateState>): void {
  state = { ...state, ...next }
  emit()
}

/* ------------------------------ 偏好 ------------------------------ */

/** 用户是否开启了自动更新（默认开启） */
export function readAutoUpdateEnabled(): boolean {
  const raw = getSetting(AUTO_UPDATE_KEY)
  return raw === null ? true : raw === '1'
}

export function writeAutoUpdateEnabled(enabled: boolean): boolean {
  setSetting(AUTO_UPDATE_KEY, enabled ? '1' : '0')
  patch({ enabled })
  if (enabled) {
    startAutoChecks()
  } else {
    stopAutoChecks()
    patch({ lastMessage: '已关闭自动更新' })
  }
  return enabled
}

/* ---------------------------- 通道判定 ---------------------------- */

/**
 * 更新通道：
 * - dev        开发模式（未打包），不检查更新
 * - prerelease 预发布版本，不检查更新（否则用户会被推到预发布版）
 * - stable     正式版，参与自动更新
 */
export function updateChannel(version: string = app.getVersion()): UpdateChannel {
  if (!app.isPackaged) return 'dev'
  return PRERELEASE_PATTERN.test(version) ? 'prerelease' : 'stable'
}

/** 打包时是否配置了更新源（resources/app-update.yml 由 electron-builder 依据 update-feed.json 写入） */
function detectFeed(): boolean {
  try {
    const url = autoUpdater.getFeedURL()
    return typeof url === 'string' && url.length > 0
  } catch {
    return false
  }
}

/* --------------------------- 更新主流程 --------------------------- */

function configureAutoUpdater(): void {
  // 只在正式版通道下载；预发布包不会被推给正式版用户
  autoUpdater.allowPrerelease = false
  // 不允许降级：旧版本用户不该被拉回更早的构建
  autoUpdater.allowDowngrade = false
  // 下载完成后在下次退出时安装；安装失败时 NSIS 安装器会回退到旧版本目录
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = {
    info: (message: unknown) => log.info(String(message)),
    warn: (message: unknown) => log.warn(String(message)),
    error: (message: unknown) => log.error(String(message))
  }
}

function attachListeners(): void {
  autoUpdater.on('checking-for-update', () => {
    log.info('检查更新')
    patch({ lastMessage: '正在检查更新…' })
  })

  autoUpdater.on('update-available', (info) => {
    const version = info?.version ?? '未知版本'
    log.info('发现新版本', { version })
    patch({ lastMessage: `发现新版本 ${version}，正在下载`, lastError: null })
  })

  autoUpdater.on('update-not-available', () => {
    log.info('已是最新版本')
    patch({ lastMessage: '已是最新版本', lastError: null })
  })

  autoUpdater.on('update-downloaded', (info) => {
    const version = info?.version ?? '未知版本'
    log.info('新版本已下载，退出后安装', { version })
    patch({ lastMessage: `新版本 ${version} 已下载，重启应用后生效`, lastError: null })
  })

  autoUpdater.on('error', (error) => {
    // 失败可回退：检查失败 / 下载失败都不会影响当前版本继续使用，
    // 下次检查会重试；用户也可以手动去 Releases 页下载。
    log.warn('自动更新失败', { error: String(error) })
    patch({ lastError: String(error), lastMessage: '更新检查失败，当前版本继续可用' })
  })
}

/** 触发一次检查；网络失败只记录，不打断应用 */
export async function checkForUpdates(manual = false): Promise<UpdateState> {
  if (!state.supported || !state.feedConfigured) {
    if (manual) patch({ lastMessage: '当前版本不检查更新' })
    return state
  }
  if (!state.enabled && !manual) return state
  try {
    patch({ lastCheckedAt: new Date().toISOString() })
    await autoUpdater.checkForUpdates()
  } catch (error) {
    log.warn('更新检查异常', { error: String(error) })
    patch({ lastError: String(error), lastMessage: '更新检查失败，当前版本继续可用' })
  }
  return state
}

function stopAutoChecks(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function startAutoChecks(): void {
  stopAutoChecks()
  if (!state.supported || !state.feedConfigured || !state.enabled) return
  setTimeout(() => {
    void checkForUpdates(false)
  }, FIRST_CHECK_DELAY_MS).unref?.()
  timer = setInterval(() => {
    void checkForUpdates(false)
  }, CHECK_INTERVAL_MS)
  timer.unref?.()
}

/**
 * 启动自动更新。
 * 调用时机：app.whenReady 之后（electron-updater 需要 app 已就绪）。
 */
export function initAutoUpdater(): void {
  if (initialized) return
  initialized = true

  const channel = updateChannel()
  patch({
    channel,
    currentVersion: app.getVersion(),
    enabled: readAutoUpdateEnabled(),
    feedConfigured: detectFeed()
  })

  if (channel === 'dev') {
    patch({ supported: false, lastMessage: '开发模式不检查更新' })
    return
  }
  if (channel === 'prerelease') {
    patch({ supported: false, lastMessage: '预发布版本不自动更新' })
    return
  }

  patch({ supported: true })
  configureAutoUpdater()
  attachListeners()

  if (!state.enabled) {
    patch({ lastMessage: '已在设置里关闭自动更新' })
    return
  }
  if (!state.feedConfigured) {
    patch({ lastMessage: '未配置更新源（apps/desktop/update-feed.json）' })
    return
  }

  log.info('自动更新已启用', { version: app.getVersion() })
  startAutoChecks()
}
