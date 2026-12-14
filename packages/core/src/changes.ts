import type { ChangeFileStatus } from './types'

/**
 * 会改文件的工具名（各 Agent 的叫法不一样）。
 * 归档会话里没有 file_edit 类型时，退而从工具调用里判断。
 */
export const WRITE_TOOLS = new Set([
  'edit',
  'write',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'applypatch',
  'write_file',
  'edit_file',
  'create_file',
  'update_file',
  'str_replace',
  'str_replace_editor',
  'writefile',
  'editfile',
  'patch',
  'create',
  'modify'
])

export interface EditSignal {
  path: string
  status: ChangeFileStatus
}

function toPosix(value: string): string {
  return value.replace(/\\/g, '/')
}

export function normalizeEditStatus(value: string | undefined): ChangeFileStatus {
  const text = (value ?? '').toLowerCase()
  if (text.includes('delete') || text.includes('remove') || text === 'rm') return 'deleted'
  if (text.includes('create') || text.includes('add') || text === 'new') return 'added'
  if (text.includes('rename') || text.includes('move')) return 'renamed'
  return 'modified'
}

/**
 * 从工具入参里找文件路径。
 * 各家 Agent 的入参结构差别很大，这里尽量多试几种常见位置。
 */
export function extractPath(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const root = payload as Record<string, unknown>

  const direct = ['file_path', 'path', 'filePath', 'file', 'notebook_path', 'target_file']
  for (const key of direct) {
    const value = root[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }

  // Claude Code 风格：{ input: { file_path } }
  const input = root.input
  if (input && typeof input === 'object') {
    const nested = extractPath(input)
    if (nested) return nested
  }

  // Codex apply_patch：入参是一整段 patch 文本
  for (const key of ['patch', 'input', 'content', 'text']) {
    const value = root[key]
    if (typeof value !== 'string') continue
    const match = value.match(/\*\*\* (?:Update|Add|Delete) File:\s*(.+)/)
    if (match) return match[1].trim()
    const diffMatch = value.match(/^\+\+\+ b\/(.+)$/m)
    if (diffMatch) return diffMatch[1].trim()
  }

  return null
}

/**
 * 从一条归档事件里判断是否改过文件。
 *
 * 优先看 type='file_edit'（dsh 会产出）；
 * 其次看 type='tool_call' 且工具名属于写文件工具。
 */
export function detectEdit(event: {
  type: string
  toolName: string | null
  text: string
  payloadRaw: string | null
}): EditSignal | null {
  if (event.type === 'file_edit') {
    // dsh 的格式是 `modify: /path/to/file`，payloadRaw 里也有 path / operation
    let payload: unknown = null
    try {
      payload = event.payloadRaw ? JSON.parse(event.payloadRaw) : null
    } catch {
      payload = null
    }
    const fromPayload = extractPath(payload)
    const fromText = event.text.match(/(?:create|modify|delete|update|add):\s*(.+)$/i)
    const path = fromPayload ?? fromText?.[1]?.trim() ?? null
    if (!path) return null
    const operation =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>).operation
        : undefined
    return {
      path: toPosix(path),
      status: normalizeEditStatus(
        typeof operation === 'string' ? operation : fromText?.[1]?.split(':')[0]
      )
    }
  }

  if (event.type !== 'tool_call') return null
  const tool = (event.toolName ?? '').trim().toLowerCase()
  if (!tool || !WRITE_TOOLS.has(tool)) return null

  let payload: unknown = null
  try {
    payload = event.payloadRaw ? JSON.parse(event.payloadRaw) : null
  } catch {
    payload = null
  }
  const path = extractPath(payload) ?? extractPath(event.text)
  if (!path) return null
  return { path: toPosix(path), status: 'modified' }
}

/**
 * 这个 Agent 能不能改文件。
 * 只有 readonly 的 Agent 不算写型。
 */
export function isWriterControl(control: string): boolean {
  return control === 'pty' || control === 'window'
}