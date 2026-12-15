import type { EventType, SessionStatus } from './types'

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
  /** 该归档会话对应的 live 会话（若有） */
  liveSessionId?: string | null
}

/**
 * live 会话与归档会话的关联关系。
 * live 是「正在跑的那条」，archive 是「Agent 自己落盘的那条」，
 * 两者指向同一段对话，关联后不再重复展示。
 */
export interface ArchiveLink {
  /** live session id */
  sessionId: string
  /** 关联到的归档会话 id；null 表示尚未关联 */
  archiveSessionId: string | null
  /** 自动关联还是用户手动指定 */
  manual: boolean
}

/**
 * 统一历史列表里的一条记录。
 * live 与 archived 合并成同一份视图，关联上的两者不再重复出现。
 */
export interface HistorySession {
  /** 统一 id：live 用 session id，archived 用归档 id */
  id: string
  kind: 'live' | 'archived'
  agentId: string
  title: string
  cwd: string | null
  startedAt: number
  endedAt: number | null
  /** live 会话的运行状态；archived 恒为 null */
  status: SessionStatus | null
  eventCount: number
  inputTokens: number
  outputTokens: number
  cost: number | null
  model: string | null
  /** 关联的 live session id（archived 记录指向它） */
  liveSessionId: string | null
  /** 关联的归档会话 id（live 记录指向它） */
  archiveSessionId: string | null
}

/** 统一 transcript 事件：live 与 archived 两种来源 */
export interface TranscriptEvent {
  id: number
  origin: 'live' | 'archive'
  sessionId: string
  seq: number
  ts: number
  type: EventType
  role: string | null
  text: string
  toolName: string | null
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

/**
 * 文件级失败：单个源文件没读出来，不影响整个导入任务。
 *
 * 与「任务级失败」的区别：任务级失败会让整次导入作废（比如扫描目录都打不开），
 * 文件级失败只是这一个文件被跳过，别的 Agent / 别的会话照常导入。
 */
export interface ArchiveFileError {
  /** 出错的 Agent（如 claude-code / opencode） */
  agentId: string
  /** 使用的 parser；SQLite 特例也可能为空 */
  parserId: string | null
  /** 出错文件的完整路径 */
  sourcePath: string
  /** 出错文件名（便于一眼看到） */
  fileName: string
  /** 失败类别：too-large / empty / timeout / crash / malformed / zstd-decompress-failed … */
  kind: string
  /** 人话描述 */
  message: string
  /** 定位到的行号；定位不到为 null */
  line: number | null
  /** 发生时间（epoch ms） */
  at: number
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
  /** 本次运行的文件级失败明细（最多保留最近若干条） */
  errors: ArchiveFileError[]
}
