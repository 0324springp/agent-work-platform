import { BrowserWindow } from 'electron'
import {
  IPC,
  WaitingDetector,
  type SessionRecord,
  type SessionStatus
} from '@awp/core'
import { createLogger } from './logger'
import { getSession, updateSession } from './db/repositories'
import { appendLiveEvent } from './db/live-repo'
import { notificationService } from './notifications'
import { readNotificationPrefs } from './preferences'

const log = createLogger('waiting')

/** 空闲心跳的检查间隔 */
const TICK_MS = 5_000

/**
 * 会话等待信号服务。
 *
 * 职责：
 * 1. 消费 PTY 输出，识别授权确认提示（高置信度）
 * 2. 定期心跳，识别长时间无输出（低置信度）
 * 3. 把结果写回 session.status（waiting / running），并广播给渲染层
 * 4. 触发系统通知与托盘角标
 *
 * 「等待」是可逆状态：Agent 一旦继续输出、或用户手动输入，立刻回到 running。
 */
class WaitingService {
  private detectors = new Map<string, WaitingDetector>()
  private timer: ReturnType<typeof setInterval> | null = null

  /** 会话启动：登记检测器 */
  attach(sessionId: string): void {
    if (this.detectors.has(sessionId)) return
    const detector = new WaitingDetector()
    detector.start(Date.now())
    this.detectors.set(sessionId, detector)
    this.ensureTimer()
    log.debug('登记等待检测器', { sessionId })
  }

  /** 会话结束：摘掉检测器并清理等待状态 */
  detach(sessionId: string): void {
    const detector = this.detectors.get(sessionId)
    if (!detector) return
    detector.stop()
    this.detectors.delete(sessionId)
    this.leaveWaiting(sessionId)
    if (this.detectors.size === 0) this.stopTimer()
  }

  /** 收到 PTY 输出 */
  push(sessionId: string, data: string): void {
    const detector = this.detectors.get(sessionId)
    if (!detector) return
    const wasWaiting = detector.isWaiting
    if (detector.push(data, Date.now())) {
      // 刚进入等待且是授权确认：落一条 approval 事件，
      // 这样这段对话在历史里也能搜到「当时在等什么」
      if (!wasWaiting && detector.waitingKind === 'approval') {
        this.recordApproval(sessionId, detector.waitingReason)
      }
      this.syncState(sessionId, detector)
    }
  }

  /** 用户手动输入：Agent 已经得到回应 */
  notifyUserInput(sessionId: string): void {
    const detector = this.detectors.get(sessionId)
    if (!detector) return
    detector.notifyUserInput()
    this.syncState(sessionId, detector)
  }

  /** 把授权确认记成一条 approval 事件 */
  private recordApproval(sessionId: string, reason: string | null): void {
    try {
      appendLiveEvent({
        sessionId,
        type: 'approval',
        role: 'system',
        text: reason ?? '需要确认',
        toolName: null
      })
    } catch (error) {
      log.warn('记录 approval 事件失败', { sessionId, error: String(error) })
    }
  }

  private ensureTimer(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  private stopTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    const now = Date.now()
    for (const [sessionId, detector] of this.detectors) {
      if (detector.tick(now)) this.syncState(sessionId, detector)
    }
  }

  /** 把检测器的判断同步到 session 记录 */
  private syncState(sessionId: string, detector: WaitingDetector): void {
    const session = getSession(sessionId)
    if (!session) return

    // 会话已经结束就别再改状态了
    if (session.status === 'done' || session.status === 'error' || session.status === 'killed') {
      return
    }

    if (detector.isWaiting) {
      this.enterWaiting(session, detector.waitingReason, detector.waitingSince)
    } else {
      this.leaveWaiting(sessionId)
    }
  }

  private enterWaiting(
    session: SessionRecord,
    reason: string | null,
    since: number
  ): void {
    if (session.status === 'waiting') return

    updateSession(session.id, {
      status: 'waiting' as SessionStatus,
      waitingSince: since,
      waitingReason: reason
    })
    log.info('会话进入等待', { sessionId: session.id, reason })

    const updated = getSession(session.id) ?? session
    notificationService.markWaiting(updated)

    const prefs = readNotificationPrefs()
    if (prefs.enabled && prefs.onWaiting) {
      notificationService.notify({
        sessionId: updated.id,
        title: '会话等待你的确认',
        body: updated.title + (reason ? '（' + reason + '）' : ''),
        kind: 'waiting'
      })
    }

    this.broadcastState(updated.id, true, reason)
  }

  private leaveWaiting(sessionId: string): void {
    const session = getSession(sessionId)
    if (!session) {
      notificationService.clearWaiting(sessionId)
      return
    }
    if (session.status !== 'waiting') {
      notificationService.clearWaiting(sessionId)
      return
    }

    updateSession(sessionId, {
      status: 'running' as SessionStatus,
      waitingSince: null,
      waitingReason: null
    })
    log.info('会话恢复运行', { sessionId })
    notificationService.clearWaiting(sessionId)
    this.broadcastState(sessionId, false, null)
  }

  /** 通知渲染层：某个会话的等待状态变了 */
  private broadcastState(
    sessionId: string,
    waiting: boolean,
    reason: string | null
  ): void {
    const session = getSession(sessionId)
    const payload = {
      sessionId,
      waiting,
      reason,
      status: session?.status ?? null,
      waitingSince: session?.waitingSince ?? null
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.evtSessionWaiting, payload)
    }
  }

  /** 会话结束时的收尾通知 */
  notifySessionFinished(session: SessionRecord, ok: boolean): void {
    notificationService.clearWaiting(session.id)
    const prefs = readNotificationPrefs()
    if (!prefs.enabled) return
    if (ok && !prefs.onFinished) return
    if (!ok && !prefs.onError) return
    notificationService.notify({
      sessionId: session.id,
      title: ok ? '会话已完成' : '会话异常退出',
      body: session.title,
      kind: ok ? 'finished' : 'error'
    })
  }
}

export const waitingService = new WaitingService()