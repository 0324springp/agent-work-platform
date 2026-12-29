/**
 * electron 的最小测试替身：只覆盖主进程源码在模块加载与测试路径里真正用到的面。
 * - app.isPackaged / getAppPath：bridgePath() 的候选路径解析；
 * - app.getPath('userData')：logger/env 落日志目录（测试写进临时目录，不打扰真实数据目录）；
 * - BrowserWindow.getAllWindows：默认无窗口，事件测试可用 mock.method 临时替换。
 * 其余 API 一律抛错，防止测试路径意外走到真实 Electron 能力。
 */
import { join } from 'node:path'

const tempDataDir = join(process.cwd(), '.tmp-smoke-bridge-tests')

export const app = {
  isPackaged: false,
  getAppPath: () => join(process.cwd(), 'apps', 'desktop'),
  getPath: (name) => {
    if (name === 'userData') return tempDataDir
    throw new Error(`测试替身不支持 app.getPath(${name})`)
  },
  getVersion: () => '0.0.0-test'
}

export class BrowserWindow {
  static getAllWindows() {
    return []
  }
}

export const screen = {
  getDisplayMatching: () => ({ scaleFactor: 1 })
}

export default { app, BrowserWindow, screen }
