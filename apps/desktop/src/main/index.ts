import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { closeDb, openDb } from './db'
import { reconcileRunningSessions, listSessions } from './db/repositories'
import { registerIpc } from './ipc'
import { createLogger } from './logger'
import { syncLaunchAtLogin, applyNativeTheme, windowBackgroundColor } from './preferences'
import { ptyManager } from './pty/manager'
import { windowSessionManager } from './window/manager'
import { thumbnailManager } from './window/thumbnail'
import { embedManager } from './window/embed'
import { startArchiveService, stopArchiveService } from './archive/importer'
import { readArchiveEnabled } from './privacy'
import { bridge } from './bridge/client'
import { startMaintenance } from './maintenance'
import { getInstallIndex, startInstallDiscovery } from './agents/install-paths'
import { invalidateAgentCache } from './agents/detect'
import { stopAllFileActivity, startFileActivity } from './file-activity'
import { importWorkBuddyChanges } from './changes/workbuddy'
import { notifyChangesChanged } from './changes/service'
import { notificationService } from './notifications'
import { initAutoUpdater } from './updater'

const log = createLogger('main')

// 必须在任何 app.getPath('userData') 调用之前设置，决定数据目录名
app.setName('AgentWorkPlatform')

// 工作台自身也走 DirectComposition（WS_EX_NOREDIRECTIONBITMAP）。DComp 表面总是合成在
// 普通子窗口 / owned 窗口之上，会把嵌入进来的 GUI Agent 窗口盖住（表现为预览区黑屏）。
// 关闭 DComp 后主窗口重新拥有重定向表面，SetParent 子窗口才能正常显示。
app.commandLine.appendSwitch('disable-direct-composition')

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: windowBackgroundColor(),
    title: 'AgentWorkPlatform',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // sandbox: true —— 渲染进程没有 Node 能力，只能用 contextBridge 暴露的 API。
      // 前提：preload 必须是 sandbox 安全的（不能 require zod 等非内置模块）。
      // 通道常量因此从 '@awp/core/channels' 取，零依赖，见 packages/core/src/channels.ts。
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  thumbnailManager.attach(mainWindow)
  embedManager.attach(mainWindow)
  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    openDb()
    bridge.onStatusChange = (status) => {
      embedManager.onBridgeStatus(status)
      if (status === 'reconnecting' || status === 'unavailable') thumbnailManager.invalidate()
    }
    // 先取出仍标记 running 的会话，再统一收敛；GUI 会话随后按 pid/hwnd 尝试接管
    const previouslyRunning = listSessions().filter((session) => session.status === 'running')
    const reconciled = reconcileRunningSessions()
    if (reconciled > 0) log.info('收敛遗留运行态会话', { count: reconciled })
    let adopted = 0
    for (const session of previouslyRunning) {
      if (session.mode !== 'window') continue
      try {
        if (await windowSessionManager.adopt(session)) {
          adopted += 1
          startFileActivity(session)
        }
      } catch (error) {
        log.debug('接管 GUI 会话失败', { sessionId: session.id, error: String(error) })
      }
    }
    if (adopted > 0) log.info('接管遗留 GUI 会话', { count: adopted })
    // 首次启动没有安装索引时先扫描，保证 GUI Agent 的 exe 路径可用；
    // 有缓存则立即开窗，后台刷新（设置页「刷新」会强制重扫）。
    if (!getInstallIndex()) {
      await startInstallDiscovery()
    } else {
      void startInstallDiscovery().then(() => invalidateAgentCache())
    }
    registerIpc()
    applyNativeTheme()
    createWindow()
    // 托盘：显示等待中的会话数；失败不影响主流程
    notificationService.init()
    log.info('应用启动', { version: app.getVersion() })
    // 把持久化的开机自启偏好同步到系统登录项（含首次运行的默认值）
    syncLaunchAtLogin()
    startMaintenance()
    // 自动更新：仅正式版通道启用，开发 / 预发布版本不参与（见 main/updater.ts）
    initAutoUpdater()
    // P2-6：归档读取（第三方 Agent 会话文件 → 本地数据库）默认关闭，
    // 只有用户在首次运行告知里同意过才启动；不开就不读任何第三方文件。
    if (readArchiveEnabled()) {
      // 后台归档：不阻塞窗口显示
      void startArchiveService()
      // WorkBuddy 历史改动 → 只读 ChangeSet（无回滚）
      void importWorkBuddyChanges()
        .then((count) => {
          if (count > 0) notifyChangesChanged()
        })
        .catch((error) => log.debug('WorkBuddy 改动导入失败', { error: String(error) }))
    } else {
      log.info('归档未开启（用户未同意），跳过第三方会话文件读取')
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    ptyManager.killAll()
    windowSessionManager.killAll()
    thumbnailManager.dispose()
    embedManager.dispose()
    stopAllFileActivity()
    bridge.shutdown()
    stopArchiveService()
    closeDb()
    notificationService.dispose()
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    ptyManager.killAll()
    windowSessionManager.killAll()
    thumbnailManager.dispose()
    embedManager.dispose()
    stopAllFileActivity()
    bridge.shutdown()
    stopArchiveService()
    closeDb()
    notificationService.dispose()
    log.info('应用退出')
  })
}
