import { createLogger } from '../logger'
import { getSession } from '../db/repositories'
import { refreshChangesForSession } from './service'

const log = createLogger('changes-auto')

/** 自动刷新间隔：运行中的会话每隔多久重算一次改动 */
const INTERVAL_MS = 20_000

/**
 * 运行中会话的自动刷新。
 *
 * 之前 ChangeSet 只在进程退出时算一次，长任务跑到一半看不到改了什么 ——
 * 这是整个审阅流程里最难受的点。
 *
 * 这里只负责「什么时候重算」；有没有变化由 refreshChangesForSession 判断，
 * 没变化就不写库也不广播，避免刷屏。
 */
class ChangeAutoRefresh {
  private sessionIds = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false

  /** 会话启动：纳入自动刷新 */
  attach(sessionId: string): void {
    if (this.sessionIds.has(sessionId)) return
    this.sessionIds.add(sessionId)
    this.ensureTimer()
    log.debug('纳入自动刷新', { sessionId })
  }

  /** 会话结束：移出自动刷新 */
  detach(sessionId: string): void {
    if (!this.sessionIds.delete(sessionId)) return
    if (this.sessionIds.size === 0) this.stopTimer()
  }

  private ensureTimer(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS)
    this.timer.unref?.()
  }

  private stopTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  private async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      for (const sessionId of [...this.sessionIds]) {
        const session = getSession(sessionId)
        // 会话已经结束：退出后由停止流程算最后一次
        if (!session || (session.status !== 'running' && session.status !== 'waiting')) {
          this.sessionIds.delete(sessionId)
          continue
        }
        await refreshChangesForSession(session)
      }
    } catch (error) {
      log.warn('自动刷新改动失败', { error: String(error) })
    } finally {
      this.ticking = false
    }
  }
}

export const changeAutoRefresh = new ChangeAutoRefresh()