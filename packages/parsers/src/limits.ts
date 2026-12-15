/**
 * 解析输入的硬上限。
 *
 * 这些数字是「单个畸形文件不能把导入拖垮」的护栏，不是业务规则。
 * 正常会话文件在几百 KB ~ 几 MB 量级；超出上限通常意味着文件本身有问题
 * （被截断、被拼接、被当成别的文件），此时**跳过或截断**比硬啃更安全。
 *
 * 护栏分四层：
 *   1. 文件体积上限 maxFileBytes —— 超了直接跳过，连解码都不做；
 *   2. 行数上限 maxLines —— 超了丢弃尾部行，避免几十万行的小文件把 CPU 打满；
 *   3. 单行长度上限 maxLineChars —— 超了截断该行（该行多半本来就解析不了）；
 *   4. 事件数上限 maxEvents —— 超了停止产出事件，内存占用有界。
 *
 * 另外还有时间预算 timeBudgetMs：解析前后各检查一次，超预算就丢弃结果。
 * 它是**软护栏**——真正的终止性保证来自上面四个上限：
 * 输入有界 ⇒ 每个 parser 的循环次数有界 ⇒ 解析必然在有界时间内结束。
 */

export interface ParseLimits {
  /** 单个文件字节上限（默认 32 MiB）。超过直接跳过，不解码 */
  maxFileBytes: number
  /** 单行字符上限（默认 1 MiB）。超出的行被截断处理 */
  maxLineChars: number
  /** 单文件行数上限（默认 20 万行）。超出的尾部行被丢弃 */
  maxLines: number
  /** 单个会话事件数上限（默认 5 万条） */
  maxEvents: number
  /** 单文件解析时间预算（毫秒，默认 5 秒）。超预算丢弃结果 */
  timeBudgetMs: number
}

export const DEFAULT_PARSE_LIMITS: ParseLimits = {
  maxFileBytes: 32 * 1024 * 1024,
  maxLineChars: 1024 * 1024,
  maxLines: 200_000,
  maxEvents: 50_000,
  timeBudgetMs: 5_000
}

/**
 * 合并调用方给的覆盖值。
 *
 * 只接受非负有限数；非法值一律回落到默认值（fail-safe：宁可宽松也不要
 * 因为一个手滑的参数把整个导入变成「什么都读不出来」）。
 */
export function resolveLimits(overrides?: Partial<ParseLimits>): ParseLimits {
  const merged: ParseLimits = { ...DEFAULT_PARSE_LIMITS }
  if (!overrides) return merged
  for (const key of Object.keys(merged) as (keyof ParseLimits)[]) {
    const value = overrides[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      merged[key] = Math.floor(value)
    }
  }
  return merged
}