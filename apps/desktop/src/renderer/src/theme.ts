import type { ITheme } from '@xterm/xterm'
import type { AppearanceMode } from '@awp/core'

export type ResolvedTheme = 'light' | 'dark'

const THEME_CACHE_KEY = 'awp.theme'

const MEDIA_QUERY = '(prefers-color-scheme: dark)'

export function systemTheme(): ResolvedTheme {
  return window.matchMedia(MEDIA_QUERY).matches ? 'dark' : 'light'
}

export function resolveTheme(mode: AppearanceMode): ResolvedTheme {
  if (mode === 'system') return systemTheme()
  return mode
}

/** 在 React 挂载前先套用缓存的主题，避免启动时闪一下反色 */
export function applyCachedTheme(): void {
  let cached: ResolvedTheme | null = null
  try {
    const raw = window.localStorage.getItem(THEME_CACHE_KEY)
    if (raw === 'light' || raw === 'dark') cached = raw
  } catch {
    /* localStorage 不可用时用系统主题 */
  }
  const theme = cached ?? systemTheme()
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

export function applyTheme(mode: AppearanceMode): ResolvedTheme {
  const theme = resolveTheme(mode)
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, theme)
  } catch {
    /* 忽略：仅影响下次启动的首帧 */
  }
  return theme
}

/** 跟随系统时监听系统深浅色变化，返回取消订阅函数 */
export function watchSystemTheme(callback: (theme: ResolvedTheme) => void): () => void {
  const media = window.matchMedia(MEDIA_QUERY)
  const listener = (event: MediaQueryListEvent): void => {
    callback(event.matches ? 'dark' : 'light')
  }
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

export const TERMINAL_THEME_DARK: ITheme = {
  background: '#0b0e14',
  foreground: '#d5deec',
  cursor: '#6aa6ff',
  cursorAccent: '#0b0e14',
  selectionBackground: '#25406b',
  black: '#1a2030',
  red: '#ff6b81',
  green: '#4ade80',
  yellow: '#fbbf24',
  blue: '#6aa6ff',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#c9d3e3',
  brightBlack: '#64748b',
  brightRed: '#ff8fa0',
  brightGreen: '#86efac',
  brightYellow: '#fcd34d',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f1f5fb'
}

export const TERMINAL_THEME_LIGHT: ITheme = {
  background: '#f4f6f9',
  foreground: '#1f2937',
  cursor: '#2563eb',
  cursorAccent: '#f4f6f9',
  selectionBackground: '#bfdbfe',
  black: '#1f2937',
  red: '#dc2626',
  green: '#15803d',
  yellow: '#a16207',
  blue: '#2563eb',
  magenta: '#7c3aed',
  cyan: '#0e7490',
  white: '#475569',
  brightBlack: '#94a3b8',
  brightRed: '#ef4444',
  brightGreen: '#16a34a',
  brightYellow: '#ca8a04',
  brightBlue: '#1d4ed8',
  brightMagenta: '#9333ea',
  brightCyan: '#0891b2',
  brightWhite: '#0f172a'
}

export function terminalTheme(theme: ResolvedTheme): ITheme {
  return theme === 'light' ? TERMINAL_THEME_LIGHT : TERMINAL_THEME_DARK
}
