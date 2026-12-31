/**
 * 本产品原生 Agent（基于 pi-coding-agent 内核）的共享类型。
 *
 * 说明：本文件严禁 import 任何 @earendil-works/pi-* 运行时包，
 * 以保持 @awp/core 对渲染层 / preload 零依赖、零负担。
 */

/**
 * 推理通道模式：
 * - 'byok'     ：当前默认，用户自带 API Key / Base URL（兼容本地 Ollama/LM Studio）
 * - 'platform' ：远期预留，接入独立服务端 streamProxy 与账号积分体系
 */
export type NativeAgentProviderMode = 'byok' | 'platform'

export type NativeAgentApprovalDecision = 'allow_once' | 'allow_session' | 'deny'

export type NativeAgentPermissionMode = 'ask' | 'full_access'

export type NativeAgentEnvKind = 'local' | 'ssh'

export type NativeAgentToolRisk = 'low' | 'medium' | 'high'

export interface SshHostConfig {
  id: string
  name: string
  host: string
  port: number
  user: string
  remotePath?: string
  privateKeyPath?: string
  hasPassword: boolean
  createdAt: number
  updatedAt: number
}

export interface SshHostSaveInput {
  id?: string
  name: string
  host: string
  port?: number
  user: string
  remotePath?: string
  privateKeyPath?: string
  password?: string
}

export interface PickedFolderInfo {
  path: string
  name: string
  gitBranch: string | null
}

export interface PiResourceItem {
  id: string
  name: string
  path: string
  description?: string
  kind: 'skill' | 'agent' | 'extension'
}

export interface AgentMcpServer {
  name: string
  command: string
  args: string[]
  url?: string
  enabled: boolean
}

export interface AgentDirOverview {
  agentDir: string
  sessionsDir: string
  skills: PiResourceItem[]
  agents: PiResourceItem[]
  extensions: PiResourceItem[]
  mcpServers: AgentMcpServer[]
}

export interface AgentExtensionCommand {
  name: string
  description: string
}

export interface NativeAgentModelItem {
  id: string
  name: string
  providerId: string
  providerName: string
  providerMode: NativeAgentProviderMode
  contextWindow?: number
  maxTokens?: number
}

export interface ByokModelDef {
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  enabled?: boolean
}

export interface ByokProviderConfig {
  id: string
  name: string
  /** OpenAI-compatible base URL，例如 https://api.deepseek.com/v1 或 http://localhost:11434/v1 */
  baseUrl: string
  /** 仅在写入时传入，读取列表时主进程会掩码为 hasApiKey + apiKeyPreview */
  apiKey?: string
  hasApiKey: boolean
  apiKeyPreview?: string
  models: ByokModelDef[]
  createdAt: number
  updatedAt: number
}

export interface ByokProviderSaveInput {
  id?: string
  name: string
  baseUrl: string
  /** 留空表示不修改已保存的 Key */
  apiKey?: string
  models: ByokModelDef[]
}

export interface ByokConnectionTestResult {
  ok: boolean
  latencyMs?: number
  modelCount?: number
  modelIds?: string[]
  error?: string
}

export interface NativeAgentThreadMeta {
  id: string
  title: string
  workspaceId: string | null
  cwd: string
  sessionFile: string
  providerMode: NativeAgentProviderMode
  providerId: string
  modelId: string
  permissionMode?: NativeAgentPermissionMode
  envKind?: NativeAgentEnvKind
  sshHostId?: string | null
  totalInputTokens: number
  totalOutputTokens: number
  /** 远期积分统计预留（内部毫积分）；当前 BYOK 恒为 0 */
  totalCreditsCost: number
  createdAt: number
  updatedAt: number
}

export interface NativeAgentCreateThreadInput {
  title?: string
  workspaceId?: string | null
  cwd?: string
  providerMode?: NativeAgentProviderMode
  providerId: string
  modelId: string
  permissionMode?: NativeAgentPermissionMode
  envKind?: NativeAgentEnvKind
  sshHostId?: string | null
}

export interface NativeAgentMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  thinking?: string
  toolCalls?: NativeAgentToolCallView[]
  timestamp: number
  inputTokens?: number
  outputTokens?: number
}

export interface NativeAgentToolCallView {
  id: string
  name: string
  argsPreview: string
  status: 'running' | 'completed' | 'error' | 'denied'
  resultPreview?: string
}

export interface NativeAgentUsageSummary {
  /** 最近一轮上下文实际占用 token 数（input + cacheRead + cacheWrite） */
  contextUsedTokens: number
  /** 累计输入 token */
  inputTokens: number
  /** 累计输出 token */
  outputTokens: number
  /** 累计缓存读取 token */
  cacheReadTokens: number
  /** 累计缓存写入 token */
  cacheWriteTokens: number
}

export interface NativeAgentThreadDetail {
  meta: NativeAgentThreadMeta
  messages: NativeAgentMessage[]
  activeToolNames: string[]
  usageSummary?: NativeAgentUsageSummary
}

export interface NativeAgentToolApprovalRequest {
  requestId: string
  threadId: string
  toolCallId: string
  toolName: string
  summary: string
  argsPreview: string
  risk: NativeAgentToolRisk
}

export type NativeAgentEvent =
  | { type: 'agent_start'; threadId: string }
  | { type: 'text_delta'; threadId: string; delta: string }
  | { type: 'thinking_delta'; threadId: string; delta: string }
  | {
      type: 'tool_start'
      threadId: string
      toolCallId: string
      toolName: string
      argsPreview: string
    }
  | {
      type: 'tool_end'
      threadId: string
      toolCallId: string
      toolName: string
      isError: boolean
      resultPreview: string
    }
  | {
      type: 'usage_update'
      threadId: string
      inputTokens: number
      outputTokens: number
      cacheReadTokens: number
      cacheWriteTokens: number
      contextUsedTokens: number
    }
  | { type: 'message_end'; threadId: string; role: string; text: string; thinking?: string }
  | { type: 'compaction'; threadId: string; status: 'start' | 'end' }
  | {
      type: 'status'
      threadId: string
      key: string
      text: string | null
    }
  | {
      type: 'notice'
      threadId: string
      level: 'info' | 'warning' | 'error'
      message: string
    }
  | { type: 'error'; threadId: string; message: string }
  | { type: 'settled'; threadId: string }
