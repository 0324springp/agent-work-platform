import { execFile } from 'node:child_process'

/**
 * 结束进程及其全部子进程。
 *
 * `bridge.killTree` 对工作台自己启动的进程走 Job Object，能杀掉整棵树；但接管来的
 * 用户进程没有 Job，只能杀根进程，Chromium 的子进程会残留并占住单实例锁，导致下次
 * 启动被转发、launcher 立刻退出（会话被判为已结束）。这里用 taskkill /T 兜底。
 */
export function killProcessTree(pid: number): Promise<void> {
  if (!pid) return Promise.resolve()
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
  })
}
