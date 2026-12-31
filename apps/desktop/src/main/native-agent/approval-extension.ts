import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import type {
  NativeAgentApprovalDecision,
  NativeAgentPermissionMode,
  NativeAgentToolRisk
} from '@awp/core'

export const SAFE_READ_TOOLS = new Set(['read', 'grep', 'find', 'ls'])

export function classifyToolRisk(toolName: string): NativeAgentToolRisk {
  if (SAFE_READ_TOOLS.has(toolName)) return 'low'
  if (toolName === 'bash' || toolName === 'powershell') return 'high'
  return 'medium'
}

export function summarizeToolCall(toolName: string, input: unknown): string {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (toolName === 'edit' || toolName === 'write') {
    const file = typeof obj.path === 'string' ? obj.path : '(未知文件)'
    return `${toolName === 'write' ? '写入文件' : '修改文件'}：${file}`
  }
  if (toolName === 'bash' || toolName === 'powershell') {
    const cmd = typeof obj.command === 'string' ? obj.command : '(空命令)'
    const brief = cmd.length > 80 ? `${cmd.slice(0, 80)}…` : cmd
    return `执行命令：${brief}`
  }
  return `调用工具：${toolName}`
}

export interface ApprovalExtensionDeps {
  threadId: string
  getPermissionMode?: () => NativeAgentPermissionMode
  requestApproval: (req: {
    threadId: string
    toolCallId: string
    toolName: string
    summary: string
    argsPreview: string
    risk: NativeAgentToolRisk
  }) => Promise<NativeAgentApprovalDecision>
}

export function formatArgsPreview(input: unknown, maxLen = 600): string {
  try {
    const text = JSON.stringify(input, null, 2)
    return text.length > maxLen ? `${text.slice(0, maxLen)}\n…(已截断)` : text
  } catch {
    return String(input)
  }
}

/**
 * 内置审批扩展：
 * - 只读工具（read / grep / find / ls）默认放行
 * - 写入与执行工具（edit / write / bash / powershell 等）阻塞等待桌面端用户审批
 * - 选择 allow_session 后，当前会话内同类工具不再重复弹窗
 */
export function createDesktopApprovalExtension(deps: ApprovalExtensionDeps): ExtensionFactory {
  const sessionAllowedTools = new Set<string>()

  return (pi) => {
    pi.on('tool_call', async (event) => {
      if (deps.getPermissionMode?.() === 'full_access') return undefined
      if (SAFE_READ_TOOLS.has(event.toolName)) return undefined
      if (sessionAllowedTools.has(event.toolName)) return undefined

      const decision = await deps.requestApproval({
        threadId: deps.threadId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        summary: summarizeToolCall(event.toolName, event.input),
        argsPreview: formatArgsPreview(event.input),
        risk: classifyToolRisk(event.toolName)
      })

      if (decision === 'allow_session') {
        sessionAllowedTools.add(event.toolName)
        return undefined
      }
      if (decision === 'deny') {
        return {
          block: true,
          reason: `用户拒绝执行工具 ${event.toolName}`
        }
      }
      return undefined
    })
  }
}
