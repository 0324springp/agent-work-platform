import { app, nativeTheme } from 'electron'
import { DEFAULT_APPEARANCE, type AppearanceMode } from '@awp/core'
import { getSetting, setSetting } from './db/repositories'
import { createLogger } from './logger'

const log = createLogger('prefs')

const APPEARANCE_KEY = 'appearance.mode'
const LAUNCH_AT_LOGIN_KEY = 'app.launchAtLogin'

const APPEARANCE_VALUES: AppearanceMode[] = ['system', 'light', 'dark']

export function readAppearance(): AppearanceMode {
  const raw = getSetting(APPEARANCE_KEY)
  return APPEARANCE_VALUES.includes(raw as AppearanceMode)
    ? (raw as AppearanceMode)
    : DEFAULT_APPEARANCE
}

export function writeAppearance(mode: AppearanceMode): AppearanceMode {
  setSetting(APPEARANCE_KEY, mode)
  // 同步 Electron 原生外观（窗口边框 / 系统菜单等）
  nativeTheme.themeSource = mode
  return mode
}

/** 启动时把持久化的外观同步给 Electron 原生层 */
export function applyNativeTheme(): void {
  nativeTheme.themeSource = readAppearance()
}

/** 按外观偏好解析出实际深浅色（system 时读取系统设置） */
export function isDarkAppearance(mode: AppearanceMode = readAppearance()): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return nativeTheme.shouldUseDarkColors
}

/** 窗口首帧背景色，避免启动时先闪一层不匹配的底色 */
export function windowBackgroundColor(): string {
  return isDarkAppearance() ? '#0b0e14' : '#f4f6f9'
}

/* ------------------------------ 开机自启 ------------------------------ */

export function readLaunchAtLogin(): boolean {
  return getSetting(LAUNCH_AT_LOGIN_KEY) === '1'
}

export function writeLaunchAtLogin(enabled: boolean): boolean {
  setSetting(LAUNCH_AT_LOGIN_KEY, enabled ? '1' : '0')
  applyLaunchAtLogin(enabled)
  return enabled
}

/**
 * 写入系统登录项。
 * 开发态下 electron.exe 直接启动不会带上应用目录，需要显式补 app.getAppPath()。
 */
export function applyLaunchAtLogin(enabled: boolean): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  try {
    const settings: Electron.Settings = { openAtLogin: enabled }
    if (process.platform === 'win32') {
      settings.path = process.execPath
      settings.args = app.isPackaged ? [] : [app.getAppPath()]
    }
    app.setLoginItemSettings(settings)
  } catch (error) {
    log.warn('设置开机自启失败', { enabled, error: String(error) })
  }
}

/** 启动时把数据库里的偏好重新同步到系统登录项，保证两边一致 */
export function syncLaunchAtLogin(): void {
  applyLaunchAtLogin(readLaunchAtLogin())
}
