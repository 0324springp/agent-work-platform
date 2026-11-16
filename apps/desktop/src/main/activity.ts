import { BrowserWindow } from 'electron'
import { IPC, type ActivityEvent, type ActivityKind, type SessionRecord } from '@awp/core'
import { createLogger } from './logger'

const log = createLogger('activity')

const MAX_EVENTS = 500

let nextId = 1
const events: ActivityEvent[] = []

export interface ActivityInput {
  kind: ActivityKind
  sessionId: string
  sessionTitle: string
  agentId: string
  message: string
  detail?: string | null
  ts?: number
}

function broadcast(event: ActivityEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.evtActivityNew, event)
  }
}

/** 记录一条活动事件；内存环形缓冲，重启后清空（会话状态本身仍持久化） */
export function recordActivity(input: ActivityInput): ActivityEvent {
  const event: ActivityEvent = {
    id: nextId++,
    ts: input.ts ?? Date.now(),
    kind: input.kind,
    sessionId: input.sessionId,
    sessionTitle: input.sessionTitle,
    agentId: input.agentId,
    message: input.message,
    detail: input.detail ?? null
  }
  events.push(event)
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
  broadcast(event)
  log.debug('活动事件', {
    kind: event.kind,
    sessionId: event.sessionId,
    message: event.message
  })
  return event
}

export function recordSessionActivity(
  session: SessionRecord,
  kind: ActivityKind,
  message: string,
  detail?: string | null
): ActivityEvent {
  return recordActivity({
    kind,
    sessionId: session.id,
    sessionTitle: session.title,
    agentId: session.agentId,
    message,
    detail
  })
}

/** 最新在前 */
export function listActivity(limit = 300): ActivityEvent[] {
  return events.slice(Math.max(0, events.length - limit)).reverse()
}

export function clearActivity(): void {
  events.length = 0
}
