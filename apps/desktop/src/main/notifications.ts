import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  Notification,
  Tray
} from 'electron'
import { IPC, type SessionRecord } from '@awp/core'
import { createLogger } from './logger'

const log = createLogger('notify')

/** 托盘图标尺寸（Windows 任务栏按 16px 渲染） */
const TRAY_SIZE = 16

/**
 * 优先加载应用专属图标（icon.ico / icon.png）；找不到时回退到 16x16 点阵 A 图标。
 */
function buildTrayImage(): Electron.NativeImage {
  const candidates = [
    join(process.resourcesPath, 'icon.ico'),
    join(process.resourcesPath, 'icon.png'),
    join(__dirname, '../../build/icon.ico'),
    join(__dirname, '../../build/icon.png')
  ]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const img = nativeImage.createFromPath(candidate)
    if (!img.isEmpty()) {
      return img.resize({ width: TRAY_SIZE, height: TRAY_SIZE, quality: 'best' })
    }
  }

  const size = TRAY_SIZE
  const buffer = Buffer.alloc(size * size * 4)
  const accent = [139, 92, 246]

  // 5x7 的字母 A 点阵
  const glyph = [
    '.###.',
    '#...#',
    '#...#',
    '#####',
    '#...#',
    '#...#',
    '#...#'
  ]
  const offsetX = Math.floor((size - 5) / 2)
  const offsetY = Math.floor((size - 7) / 2)

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const gx = x - offsetX
      const gy = y - offsetY
      const on =
        gx >= 0 && gx < 5 && gy >= 0 && gy < 7 && glyph[gy][gx] === '#'
      const i = (y * size + x) * 4
      // BGRA
      buffer[i] = on ? accent[2] : 0
      buffer[i + 1] = on ? accent[1] : 0
      buffer[i + 2] = on ? accent[0] : 0
      buffer[i + 3] = on ? 255 : 0
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size })
}

export interface NoticePayload {
  sessionId: string
  title: string
  body: string
  /** 通知类型：waiting / finished / error */
  kind: 'waiting' | 'finished' | 'error'
}

function broadcast(payload: NoticePayload): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.evtNotification, payload)
  }
}

class NotificationService {
  private tray: Tray | null = null
  /** 当前处于等待状态的会话：sessionId -> 会话 */
  private waiting = new Map<string, SessionRecord>()

  /** 创建托盘；失败不应阻断应用启动 */
  init(): void {
    if (this.tray) return
    try {
      this.tray = new Tray(buildTrayImage())
      this.tray.setToolTip('AgentWorkPlatform')
      this.tray.on('click', () => this.focusMainWindow())
      this.refreshTray()
      log.info('托盘已创建')
    } catch (error) {
      log.warn('创建托盘失败，通知降级为系统气泡', { error: String(error) })
      this.tray = null
    }
  }

  dispose(): void {
    this.waiting.clear()
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  /** 会话进入等待状态：登记并刷新托盘角标 */
  markWaiting(session: SessionRecord): void {
    this.waiting.set(session.id, session)
    this.refreshTray()
  }

  /** 会话离开等待状态 */
  clearWaiting(sessionId: string): void {
    if (this.waiting.delete(sessionId)) this.refreshTray()
  }

  waitingCount(): number {
    return this.waiting.size
  }

  /**
   * 弹出系统通知。
   * 点击通知会聚焦主窗口，并让渲染层跳到对应会话。
   */
  notify(payload: NoticePayload): void {
    broadcast(payload)
    try {
      if (!Notification.isSupported()) return
      const notification = new Notification({
        title: payload.title,
        body: payload.body,
        silent: false
      })
      notification.on('click', () => {
        this.focusMainWindow()
        broadcast(payload)
      })
      notification.show()
    } catch (error) {
      log.warn('发送系统通知失败', { error: String(error) })
    }
  }

  private focusMainWindow(): void {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  /** 托盘菜单：列出所有等待中的会话 */
  private refreshTray(): void {
    if (!this.tray) return
    const count = this.waiting.size
    // Windows 用 setTitle 在图标旁显示数字
    this.tray.setTitle(count > 0 ? String(count) : '')

    const waitingItems: Electron.MenuItemConstructorOptions[] = [...this.waiting.values()].map(
      (session) => ({
        label: '等待中：' + session.title,
        click: () => {
          this.focusMainWindow()
          broadcast({
            sessionId: session.id,
            title: session.title,
            body: '',
            kind: 'waiting'
          })
        }
      })
    )

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label:
          count > 0
            ? count + ' 个会话等待你的确认'
            : 'AgentWorkPlatform ' + app.getVersion(),
        enabled: false
      },
      { type: 'separator' }
    ]
    if (waitingItems.length > 0) {
      template.push(...waitingItems)
      template.push({ type: 'separator' })
    }
    template.push(
      {
        label: '打开工作台',
        click: () => this.focusMainWindow()
      },
      {
        label: '退出',
        click: () => {
          this.dispose()
          app.quit()
        }
      }
    )
    this.tray.setContextMenu(Menu.buildFromTemplate(template))
  }
}

export const notificationService = new NotificationService()