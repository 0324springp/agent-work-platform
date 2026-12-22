/**
 * JSON-RPC 2.0 的首包必须是 hello {protocol:{major,minor}}（id=0）。
 * 协议号独立于应用和 Cargo 包版本，两端均校验 u32，禁止缺省或猜版本。
 * 同主版本兼容：次版本只允许新增可选字段 / 方法，调用新增方法前检查对端
 * minor，未知方法按功能降级。删除字段、改变语义或新增必填项必须升主版本。
 * 修改时同步 native/agent-bridge/src/main.rs 和该目录 README。
 */
export const BRIDGE_PROTOCOL = { major: 1, minor: 1 } as const

/**
 * window.overlayDemote 在协议 1.1 引入：应用内浮层打开时把浮层压到主窗口之下。
 * 调用前先看对端 minor；旧桥（1.0）不认识这个方法，按方法级降级处理。
 */
export const BRIDGE_MINOR_OVERLAY_DEMOTE = 1

export interface BridgeProtocolVersion {
  major: number
  minor: number
}

export type BridgeStatus = 'connecting' | 'connected' | 'reconnecting' | 'unavailable'

export interface BridgeStatusEvent {
  status: BridgeStatus
  /** 从 1 起，仅重连时有值。 */
  attempt: number | null
  message: string
}

/** 复用 evtEmbedHint。全局桥接事件 sessionId 为空，不冒充某个会话的嵌入提示。 */
export interface EmbedHintEvent {
  sessionId: string
  reason: string
  bridge?: BridgeStatusEvent
}

export type BridgeHandshakeResult =
  | { ok: true; protocol: BridgeProtocolVersion }
  | { ok: false; errorCode: 'protocol_mismatch' | 'bad_handshake_response'; message: string }

function isComponent(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff
}

export function parseProtocolField(value: unknown): BridgeProtocolVersion | null {
  if (!value || typeof value !== 'object') return null
  const { major, minor } = value as Record<string, unknown>
  return isComponent(major) && isComponent(minor) ? { major, minor } : null
}

const local = `v${BRIDGE_PROTOCOL.major}.${BRIDGE_PROTOCOL.minor}`

/** 即使对端声称 ok，也要独立验证它的主、次版本。 */
export function evaluateBridgeProtocol(value: unknown): BridgeHandshakeResult {
  const remote = parseProtocolField(value)
  if (!remote) {
    return {
      ok: false,
      errorCode: 'bad_handshake_response',
      message: `bridge 协议握手失败：应用协议 ${local}，agent-bridge 未提供有效协议版本（major、minor 均须为无符号 32 位整数）。请升级到配套版本。`
    }
  }
  if (remote.major === BRIDGE_PROTOCOL.major) return { ok: true, protocol: remote }
  return {
    ok: false,
    errorCode: 'protocol_mismatch',
    message: `bridge 协议版本不兼容：应用协议 ${local}，agent-bridge 协议 v${remote.major}.${remote.minor}。主版本不同，请升级应用与 agent-bridge 到配套版本。`
  }
}

/** 旧桥对 hello 返回 JSON-RPC 未知方法，不能把包版本或 ping 成功当作协商成功。 */
export function evaluateBridgeHello(reply: unknown): BridgeHandshakeResult {
  const { jsonrpc, id, result, error } = (reply ?? {}) as {
    jsonrpc?: unknown
    id?: unknown
    result?: { ok?: unknown; protocol?: unknown; message?: unknown }
    error?: { message?: unknown }
  }
  const verdict = evaluateBridgeProtocol(result?.protocol)
  const detail = error?.message ?? result?.message
  const reason = typeof detail === 'string' && detail ? ' 对端说明：' + detail.slice(0, 240) : ''
  if (!verdict.ok) return { ...verdict, message: verdict.message + reason }
  if (jsonrpc !== '2.0' || id !== 0 || error !== undefined || result?.ok !== true) {
    const { major, minor } = verdict.protocol
    return {
      ok: false,
      errorCode: 'bad_handshake_response',
      message: `bridge 协议握手失败：应用协议 ${local}，agent-bridge 协议 v${major}.${minor}。hello 被拒绝或应答格式错误。${reason}`
    }
  }
  return verdict
}
