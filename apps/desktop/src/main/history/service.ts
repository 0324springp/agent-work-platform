import {
  matchLiveToArchive,
  type HistorySession,
  type TranscriptEvent
} from '@awp/core'
import { createLogger } from '../logger'
import { listArchivedSessions, listArchivedEvents } from '../db/archive-repo'
import { listLiveEvents } from '../db/live-repo'
import {
  listLinkedArchiveIds,
  listSessions,
  listUnlinkedSessions,
  setSessionArchiveLink
} from '../db/repositories'

const log = createLogger('history')

/**
 * 扫描未关联的 live 会话，尝试给它们找到归档孪生。
 * 归档导入每跑完一轮就调用一次。
 */
export function autoLinkSessions(): number {
  const archived = listArchivedSessions()
  if (archived.length === 0) return 0

  // 已经被占用的归档会话不能再被认领（保证一对一）
  const taken = listLinkedArchiveIds()

  let linked = 0
  for (const live of listUnlinkedSessions()) {
    const candidate = archived.find(
      (item) => !taken.has(item.id) && matchLiveToArchive(live, item)
    )
    if (!candidate) continue
    taken.add(candidate.id)
    setSessionArchiveLink(live.id, candidate.id)
    linked += 1
    log.info('关联 live 会话与归档会话', {
      sessionId: live.id,
      archiveSessionId: candidate.id,
      agent: live.agentId
    })
  }
  return linked
}

/**
 * 统一历史列表：live 与 archived 合并。
 * 已经关联上的两者只保留一条（以 live 为准，附带归档 id）。
 */
export function listHistorySessions(
  agentId?: string,
  limit = 200
): HistorySession[] {
  const liveSessions = listSessions().filter(
    (session) => session.mode === 'pty' || session.mode === 'window'
  )
  const archived = listArchivedSessions(agentId)
  const archivedById = new Map(archived.map((item) => [item.id, item]))
  // 已被 live 会话认领的归档记录不再单独出现在列表里
  const claimed = listLinkedArchiveIds()

  const result: HistorySession[] = []

  for (const session of liveSessions) {
    if (agentId && session.agentId !== agentId) continue
    const twin = session.archiveSessionId
      ? archivedById.get(session.archiveSessionId) ?? null
      : null
    result.push({
      id: session.id,
      kind: 'live',
      agentId: session.agentId,
      title: session.title,
      cwd: session.cwd,
      startedAt: session.startedAt ?? session.createdAt,
      endedAt: session.endedAt,
      status: session.status,
      eventCount: twin ? twin.eventCount : 0,
      inputTokens: twin ? twin.inputTokens : 0,
      outputTokens: twin ? twin.outputTokens : 0,
      cost: twin ? twin.cost : null,
      model: twin ? twin.model : null,
      liveSessionId: session.id,
      archiveSessionId: twin ? twin.id : null
    })
  }

  for (const item of archived) {
    // 已经和 live 关联上的，不再单独出现
    if (claimed.has(item.id)) continue
    result.push({
      id: item.id,
      kind: 'archived',
      agentId: item.agentId,
      title: item.title,
      cwd: item.cwd,
      startedAt: item.startedAt,
      endedAt: item.endedAt,
      status: null,
      eventCount: item.eventCount,
      inputTokens: item.inputTokens,
      outputTokens: item.outputTokens,
      cost: item.cost,
      model: item.model,
      liveSessionId: null,
      archiveSessionId: item.id
    })
  }

  result.sort((a, b) => b.startedAt - a.startedAt)
  return result.slice(0, limit)
}

/**
 * 统一 transcript：把 live 事件与归档事件按时间合并。
 * source='auto' 时，如果 live 会话已经关联了归档孪生，两者一起返回。
 */
export function listHistoryEvents(input: {
  sessionId: string
  offset: number
  limit: number
  source: 'live' | 'archive' | 'auto'
}): TranscriptEvent[] {
  const { sessionId, offset, limit, source } = input
  const events: TranscriptEvent[] = []

  const live = listSessions().find((session) => session.id === sessionId)

  // sessionId 可能指 live 会话，也可能直接指归档会话：
  // live 会话去取它的归档孪生，归档会话就用它自己。
  const archiveId =
    source === 'live'
      ? null
      : live
        ? live.archiveSessionId
        : sessionId

  if (source !== 'archive') {
    for (const event of listLiveEvents(sessionId, 10_000)) {
      events.push({
        id: event.id,
        origin: 'live',
        sessionId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        role: event.role,
        text: event.text,
        toolName: event.toolName
      })
    }
  }

  if (archiveId) {
    for (const event of listArchivedEvents(archiveId, 0, 10_000)) {
      events.push({
        id: event.id,
        origin: 'archive',
        sessionId,
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        role: event.role,
        text: event.text,
        toolName: event.toolName
      })
    }
  }

  events.sort((a, b) => a.ts - b.ts || a.seq - b.seq)
  return events.slice(offset, offset + limit)
}