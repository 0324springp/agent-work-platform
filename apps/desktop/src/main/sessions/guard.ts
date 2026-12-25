import { isWriterControl, type SessionRecord } from '@awp/core'
import { createLogger } from '../logger'
import { getAgent } from '../agents/detect'
import { listSessions } from '../db/repositories'

const log = createLogger('session-guard')

/** 处于这两种状态就算「还占着这个工作区」 */
const ACTIVE_STATUSES = new Set(['running', 'waiting'])

/**
 * 这个 Agent 能不能改文件。
 * 只有 readonly 的 Agent 不算写型；拿不到 Agent 信息时按「能写」处理，宁可拦住也不放行。
 */
export function canWriteFiles(agentId: string): boolean {
  const agent = getAgent(agentId)
  if (!agent) return true
  return isWriterControl(agent.control)
}

/**
 * 找出与给定会话抢同一个工作区的写型会话。
 *
 * 红线 #3：同一 workspace 禁止两个 running 的写型会话，
 * 否则两个 Agent 会互相覆盖文件，M5 的并行编排必须先解决这一点。
 */
export function findConflictingWriter(session: SessionRecord): SessionRecord | null {
  // 独立 GUI 工具会话不关联工作区，不做工作区写互斥检查
  if (!session.workspaceId) return null
  for (const other of listSessions()) {
    if (other.id === session.id) continue
    if (other.workspaceId !== session.workspaceId) continue
    if (!ACTIVE_STATUSES.has(other.status)) continue
    if (!canWriteFiles(other.agentId)) continue
    return other
  }
  return null
}

/**
 * 启动会话前的互斥检查。
 * 冲突时抛出带明确指引的错误，由 IPC 直接回给渲染层显示。
 */
export function assertNoConflictingWriter(session: SessionRecord): void {
  const conflict = findConflictingWriter(session)
  if (!conflict) return
  const agent = getAgent(conflict.agentId)
  const workspace = session.cwd
  const message =
    '工作区「' +
    workspace +
    '」已有写型会话在运行：' +
    (agent?.name ?? conflict.agentId) +
    ' · ' +
    conflict.title +
    '（' +
    conflict.status +
    '）。同时跑两个写型 Agent 会互相覆盖文件，请先停止它再启动当前会话。'
  log.warn('拒绝启动：工作区存在并发的写型会话', {
    sessionId: session.id,
    conflictSessionId: conflict.id,
    agentId: conflict.agentId
  })
  throw new Error(message)
}