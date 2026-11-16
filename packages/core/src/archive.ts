import type { EventType } from './types'

/** 归档来源的物理形态 */
export type ArchiveSourceKind = 'jsonl' | 'jsonl-zstd' | 'sqlite'

/** 从外部 Agent 历史目录导入的会话（只读） */
export interface ArchivedSession {
  id: string
  agentId: string
  workspaceId: string | null
  title: string
  cwd: string | null
  sourcePath: string
  sourceKind: ArchiveSourceKind
  model: string | null
  startedAt: number
  endedAt: number | null
  messageCount: number
  eventCount: number
  inputTokens: number
  outputTokens: number
  cost: number | null
  bytes: number
  mtime: number
  importedAt: number
}

/** 归一化后的归档事件 */
export interface ArchivedEvent {
  id: number
  sessionId: string
  seq: number
  ts: number
  type: EventType
  role: string | null
  text: string
  toolName: string | null
  payloadRaw: string | null
}

export interface ArchiveSearchHit {
  eventId: number
  sessionId: string
  seq: number
  ts: number
  type: EventType
  role: string | null
  toolName: string | null
  snippet: string
  sessionTitle: string
  agentId: string
  cwd: string | null
}

export interface ArchiveAgentStats {
  agentId: string
  sessions: number
  events: number
  inputTokens: number
  outputTokens: number
  cost: number
}

export interface ArchiveStats {
  sessions: number
  events: number
  inputTokens: number
  outputTokens: number
  cost: number
  byAgent: ArchiveAgentStats[]
  lastImportAt: number | null
}

/** 导入任务状态，同时用于 IPC 查询与进度事件 */
export interface ArchiveStatus {
  running: boolean
  scanned: number
  imported: number
  skipped: number
  failed: number
  currentSource: string | null
  lastImportAt: number | null
  lastError: string | null
}
