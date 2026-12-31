import type { NativeAgentProviderMode, NativeAgentThreadMeta } from '@awp/core'
import { getDb } from './index'

interface ThreadRow {
  id: string
  title: string
  workspace_id: string | null
  cwd: string
  session_file: string
  provider_mode: string
  provider_id: string
  model_id: string
  total_input_tokens: number
  total_output_tokens: number
  total_credits_cost: number
  created_at: number
  updated_at: number
}

function rowToMeta(row: ThreadRow): NativeAgentThreadMeta {
  return {
    id: row.id,
    title: row.title,
    workspaceId: row.workspace_id,
    cwd: row.cwd,
    sessionFile: row.session_file,
    providerMode: (row.provider_mode === 'platform' ? 'platform' : 'byok') as NativeAgentProviderMode,
    providerId: row.provider_id,
    modelId: row.model_id,
    totalInputTokens: row.total_input_tokens,
    totalOutputTokens: row.total_output_tokens,
    totalCreditsCost: row.total_credits_cost,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function listNativeAgentThreads(): NativeAgentThreadMeta[] {
  const rows = getDb()
    .prepare('SELECT * FROM native_agent_threads ORDER BY updated_at DESC')
    .all() as ThreadRow[]
  return rows.map(rowToMeta)
}

export function getNativeAgentThread(id: string): NativeAgentThreadMeta | null {
  const row = getDb()
    .prepare('SELECT * FROM native_agent_threads WHERE id = ?')
    .get(id) as ThreadRow | undefined
  return row ? rowToMeta(row) : null
}

export function insertNativeAgentThread(meta: NativeAgentThreadMeta): NativeAgentThreadMeta {
  getDb()
    .prepare(
      `INSERT INTO native_agent_threads (
        id, title, workspace_id, cwd, session_file,
        provider_mode, provider_id, model_id,
        total_input_tokens, total_output_tokens, total_credits_cost,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      meta.id,
      meta.title,
      meta.workspaceId,
      meta.cwd,
      meta.sessionFile,
      meta.providerMode,
      meta.providerId,
      meta.modelId,
      meta.totalInputTokens,
      meta.totalOutputTokens,
      meta.totalCreditsCost,
      meta.createdAt,
      meta.updatedAt
    )
  return meta
}

export function renameNativeAgentThread(id: string, title: string): NativeAgentThreadMeta {
  const now = Date.now()
  getDb()
    .prepare('UPDATE native_agent_threads SET title = ?, updated_at = ? WHERE id = ?')
    .run(title, now, id)
  const updated = getNativeAgentThread(id)
  if (!updated) throw new Error(`会话不存在: ${id}`)
  return updated
}

export function deleteNativeAgentThread(id: string): void {
  getDb().prepare('DELETE FROM native_agent_threads WHERE id = ?').run(id)
}

export function addNativeAgentUsage(
  id: string,
  inputTokens: number,
  outputTokens: number,
  creditsCost = 0
): void {
  const now = Date.now()
  getDb()
    .prepare(
      `UPDATE native_agent_threads
       SET total_input_tokens = total_input_tokens + ?,
           total_output_tokens = total_output_tokens + ?,
           total_credits_cost = total_credits_cost + ?,
           updated_at = ?
       WHERE id = ?`
    )
    .run(Math.max(0, Math.floor(inputTokens)), Math.max(0, Math.floor(outputTokens)), Math.max(0, Math.floor(creditsCost)), now, id)
}

export function touchNativeAgentThread(id: string): void {
  getDb()
    .prepare('UPDATE native_agent_threads SET updated_at = ? WHERE id = ?')
    .run(Date.now(), id)
}

export function updateNativeAgentThreadModel(
  id: string,
  providerId: string,
  modelId: string
): void {
  getDb()
    .prepare(
      'UPDATE native_agent_threads SET provider_id = ?, model_id = ?, updated_at = ? WHERE id = ?'
    )
    .run(providerId, modelId, Date.now(), id)
}

export function updateNativeAgentSessionFile(id: string, sessionFile: string): void {
  getDb()
    .prepare('UPDATE native_agent_threads SET session_file = ? WHERE id = ?')
    .run(sessionFile, id)
}
