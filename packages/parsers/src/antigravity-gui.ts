/**
 * Antigravity GUI 的会话解析（SQLite 来源）。
 *
 * 数据在 ~/.gemini/antigravity/conversations/<cascade-id>.db：
 *   · trajectory_meta：会话标识（cascade_id / trajectory_id）
 *   · steps：每个步骤一行，step_payload / metadata 是 protobuf 二进制
 *
 * 与 ZCode 一样，这里只放「行 → 统一事件」的纯逻辑，数据库访问留在主进程。
 * protobuf 没有公开的 .proto，按 wire format 读取已在本机实测的字段：
 *   · step_type 14：payload[19].2 为用户输入
 *   · step_type 15：payload[20] 的 3=思考、1/8=回复、7=工具调用（1 id / 2 名称 / 3 参数 JSON）
 *   · step_type 132：payload[140].2.1 为工具输出、payload[31].2 为工具错误、metadata[4].1 为调用 id
 *   · step_type 17：payload[24].3.2 为 API/模型错误
 *   · step_type 101：系统/子代理通知，忽略
 *   · metadata[1] 为时间戳（1 秒、2 纳秒）
 */

import { decodeUtf8 } from './safe'
import {
  cleanText,
  countMessages,
  makeTitle,
  resequence,
  type ParsedEvent,
  type ParsedRole,
  type ParsedSession
} from './types'

export interface AntigravityGuiSessionRow {
  trajectory_id?: string | null
  cascade_id?: string | null
  trajectory_type?: number | null
  source?: number | null
}

export interface AntigravityGuiStepRow {
  idx: number
  step_type: number
  status?: number | null
  /** metadata blob 的 base64（SQLite 里是 BLOB） */
  metadata?: string | null
  /** step_payload blob 的 base64（SQLite 里是 BLOB） */
  step_payload?: string | null
}

export interface AntigravityGuiIssue {
  line: number | null
  message: string
}

export interface AntigravityGuiParseOptions {
  onIssue?: (issue: AntigravityGuiIssue) => void
  /** 单个会话的事件数上限（内存护栏） */
  maxEvents?: number
}

interface WireField {
  field: number
  wire: number
  value: number | Uint8Array
}

function decodeVarint(bytes: Uint8Array, start: number): { value: number; next: number } | null {
  let value = 0
  let factor = 1
  for (let i = 0; i < 10; i += 1) {
    const index = start + i
    if (index >= bytes.length) return null
    const byte = bytes[index]
    value += (byte & 0x7f) * factor
    if (!(byte & 0x80)) return { value, next: index + 1 }
    factor *= 128
    if (factor > Number.MAX_SAFE_INTEGER) return null
  }
  return null
}

/** 最小 protobuf wire-format 解码；截断 / 未知 wire 类型一律返回 null。 */
function decodeFields(bytes: Uint8Array): WireField[] | null {
  const fields: WireField[] = []
  let offset = 0
  while (offset < bytes.length) {
    const tag = decodeVarint(bytes, offset)
    if (!tag) return null
    offset = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value % 8
    if (field <= 0) return null
    if (wire === 0) {
      const varint = decodeVarint(bytes, offset)
      if (!varint) return null
      offset = varint.next
      fields.push({ field, wire, value: varint.value })
    } else if (wire === 1) {
      if (offset + 8 > bytes.length) return null
      fields.push({ field, wire, value: bytes.slice(offset, offset + 8) })
      offset += 8
    } else if (wire === 2) {
      const length = decodeVarint(bytes, offset)
      if (!length) return null
      offset = length.next
      const end = offset + length.value
      if (length.value < 0 || end > bytes.length) return null
      fields.push({ field, wire, value: bytes.slice(offset, end) })
      offset = end
    } else if (wire === 5) {
      if (offset + 4 > bytes.length) return null
      fields.push({ field, wire, value: bytes.slice(offset, offset + 4) })
      offset += 4
    } else {
      return null
    }
  }
  return fields
}

function decodeBase64(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (typeof value !== 'string' || !value) return null
  const g = globalThis as unknown as {
    Buffer?: { from(input: string, encoding: string): Uint8Array }
  }
  if (!g.Buffer?.from) return null
  try {
    return new Uint8Array(g.Buffer.from(value, 'base64'))
  } catch {
    return null
  }
}

function lastBytes(fields: WireField[] | null, field: number): Uint8Array | null {
  if (!fields) return null
  for (let i = fields.length - 1; i >= 0; i -= 1) {
    const item = fields[i]
    if (item.field === field && item.value instanceof Uint8Array) return item.value
  }
  return null
}

function allBytes(fields: WireField[] | null, field: number): Uint8Array[] {
  if (!fields) return []
  const out: Uint8Array[] = []
  for (const item of fields) {
    if (item.field === field && item.value instanceof Uint8Array) out.push(item.value)
  }
  return out
}

function lastVarint(fields: WireField[] | null, field: number): number | null {
  if (!fields) return null
  for (let i = fields.length - 1; i >= 0; i -= 1) {
    const item = fields[i]
    if (item.field === field && typeof item.value === 'number') return item.value
  }
  return null
}

function stringOf(bytes: Uint8Array | null): string {
  return bytes ? decodeUtf8(bytes).text : ''
}

function stringField(fields: WireField[] | null, field: number): string {
  return stringOf(lastBytes(fields, field))
}

function subFields(fields: WireField[] | null, field: number): WireField[] | null {
  const bytes = lastBytes(fields, field)
  return bytes ? decodeFields(bytes) : null
}

function timestampOf(meta: WireField[] | null): number | null {
  const inner = subFields(meta, 1)
  if (!inner) return null
  const seconds = lastVarint(inner, 1)
  if (seconds === null || !Number.isFinite(seconds)) return null
  const nanos = lastVarint(inner, 2) ?? 0
  const ms = seconds * 1000 + Math.floor(nanos / 1_000_000)
  return Number.isFinite(ms) ? ms : null
}

function callIdOf(meta: WireField[] | null): string | null {
  const inner = subFields(meta, 4)
  const id = stringField(inner, 1).trim()
  return id || null
}

function parseArgs(raw: string): unknown {
  const text = raw.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return raw
  }
}

function argsText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

/** 按 ZCode 的行级解析边界收集事件；坏步骤跳过，不影响其它步骤。 */
export function parseAntigravityGuiSession(
  session: AntigravityGuiSessionRow | null,
  steps: AntigravityGuiStepRow[],
  options: AntigravityGuiParseOptions = {}
): ParsedSession | null {
  const { onIssue, maxEvents } = options
  const events: ParsedEvent[] = []
  const toolNames = new Map<string, string>()
  let capped = false
  let lastTs = 0
  let startedAt: number | null = null
  let endedAt: number | null = null
  let firstUserText: string | null = null

  const push = (
    ts: number,
    type: ParsedEvent['type'],
    role: ParsedRole | undefined,
    text: string,
    extra?: { toolName?: string; payloadRaw?: unknown }
  ): void => {
    if (!text.trim() && type !== 'tool_call') return
    if (maxEvents !== undefined && events.length >= maxEvents) {
      if (!capped) {
        capped = true
        onIssue?.({
          line: null,
          message: `事件数达到上限 ${maxEvents}，后续事件被丢弃`
        })
      }
      return
    }
    events.push({ seq: 0, ts, type, role, text, ...extra })
  }

  steps.forEach((row, index) => {
    const line = Number.isFinite(row.idx) ? row.idx : index
    const metaBytes = decodeBase64(row.metadata)
    const meta = metaBytes ? decodeFields(metaBytes) : null
    if (metaBytes && !meta) {
      onIssue?.({ line, message: '步骤 metadata 不是合法 protobuf，已跳过时间戳' })
    }
    const stamp = timestampOf(meta)
    const ts = stamp ?? lastTs
    if (stamp !== null) {
      if (startedAt === null) startedAt = stamp
      endedAt = stamp
      lastTs = stamp
    }

    if (row.step_type === 101) return

    const payloadBytes = decodeBase64(row.step_payload)
    if (!payloadBytes) {
      onIssue?.({ line, message: '步骤缺少可解码的 step_payload，已跳过' })
      return
    }
    const payload = decodeFields(payloadBytes)
    if (!payload) {
      onIssue?.({ line, message: '步骤 step_payload 不是合法 protobuf，已跳过' })
      return
    }

    if (row.step_type === 14) {
      const user = subFields(payload, 19)
      if (!user) {
        onIssue?.({ line, message: '用户输入步骤缺少 payload[19]，已跳过' })
        return
      }
      const fallback = subFields(user, 3)
      const text = cleanText(stringField(user, 2) || stringField(fallback, 1))
      if (text) {
        push(ts, 'message', 'user', text)
        if (!firstUserText) firstUserText = text
      }
      return
    }

    if (row.step_type === 15) {
      const response = subFields(payload, 20)
      if (!response) {
        onIssue?.({ line, message: '模型响应步骤缺少 payload[20]，已跳过' })
        return
      }
      const thinking = cleanText(stringField(response, 3))
      if (thinking) push(ts, 'reasoning', 'assistant', thinking)
      const content = cleanText(stringField(response, 1) || stringField(response, 8))
      if (content) push(ts, 'message', 'assistant', content)
      const seenCalls = new Set<string>()
      for (const blob of allBytes(response, 7)) {
        const call = decodeFields(blob)
        if (!call) {
          onIssue?.({ line, message: '工具调用载荷不是合法 protobuf，已跳过' })
          continue
        }
        const callId = stringField(call, 1).trim()
        if (callId && seenCalls.has(callId)) continue
        if (callId) seenCalls.add(callId)
        const name = cleanText(stringField(call, 2)).trim() || 'tool'
        const rawArgs = stringField(call, 3)
        const payloadRaw = parseArgs(rawArgs)
        push(ts, 'tool_call', 'assistant', cleanText(argsText(payloadRaw)), {
          toolName: name,
          payloadRaw
        })
        if (callId) toolNames.set(callId, name)
      }
      return
    }

    if (row.step_type === 132) {
      const callId = callIdOf(meta) ?? callIdOf(subFields(payload, 5))
      let output = ''
      const errorFields = subFields(payload, 31)
      if (errorFields) {
        output = cleanText(stringField(errorFields, 2) || stringField(errorFields, 3))
      }
      if (!output) {
        const tool = subFields(payload, 140)
        const result = subFields(tool, 2)
        output = cleanText(stringField(result, 1) || stringField(result, 3))
      }
      const toolName = callId ? toolNames.get(callId) : undefined
      if (output) push(ts, 'tool_result', 'tool', output, toolName ? { toolName } : undefined)
      return
    }

    if (row.step_type === 17) {
      const error = subFields(payload, 24)
      const nested = subFields(error, 3)
      const text = cleanText(
        stringField(nested, 2) || stringField(nested, 3) || stringField(error, 2)
      )
      if (text) push(ts, 'error', 'system', text)
      else onIssue?.({ line, message: '错误步骤缺少可读错误文本，已跳过' })
      return
    }
  })

  if (events.length === 0) return null
  resequence(events)
  const start = startedAt ?? events[0]?.ts ?? lastTs
  const end = endedAt ?? events[events.length - 1]?.ts ?? start
  const sourceId =
    session?.cascade_id?.trim() || session?.trajectory_id?.trim() || null
  return {
    sourceId,
    agentId: 'antigravity-gui',
    title: makeTitle(
      [firstUserText],
      'Antigravity GUI · ' + new Date(start).toLocaleString()
    ),
    cwd: null,
    startedAt: start,
    endedAt: end,
    model: null,
    inputTokens: 0,
    outputTokens: 0,
    cost: null,
    messageCount: countMessages(events),
    events
  }
}
