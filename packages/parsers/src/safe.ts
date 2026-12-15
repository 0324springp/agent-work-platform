/**
 * 解析边界：所有 parser 的统一入口。
 *
 * 目标很具体——**单个文件的解析失败永远不致命**：
 *   · 不抛未捕获异常（主进程不崩）；
 *   · 不让整个归档导入任务失败（别的文件照常导入）；
 *   · 错误信息能定位到「哪个 Agent / 哪个文件 / 哪一行」。
 *
 * 失败分两层，不要混：
 *   · 文件级失败（file-level）：本文件被跳过，任务继续。failure.kind 属于
 *     too-large / empty / timeout / crash / no-session。
 *   · 任务级失败（task-level）：扫描本身失败（目录读不了、数据库打不开），
 *     由调用方决定是否终止整个任务——边界层不处理这一层。
 *
 * 这个模块不依赖 electron / node:fs，只依赖 TextDecoder（Node 与浏览器都有）。
 */

import { resolveLimits, type ParseLimits } from './limits'
import type { ParseInput, ParsedSession, ParserIssue, SessionParser } from './types'

/** 解析过程中的问题（不一定导致失败） */
export type ParseIssueKind =
  | 'malformed-line'
  | 'invalid-structure'
  | 'truncated-line'
  | 'too-many-lines'
  | 'invalid-utf8'
  | 'event-cap'
  | 'timeout'

export interface ParseIssue {
  kind: ParseIssueKind
  /** 1 起的行号；文件级问题为 null */
  line: number | null
  message: string
  /** 同类问题出现的次数（超过上报上限后只累加计数） */
  count?: number
}

/** 文件级失败的原因 */
export type ParseFailureKind = 'too-large' | 'empty' | 'timeout' | 'crash' | 'no-session'

export interface ParseFailure {
  kind: ParseFailureKind
  /** 出错的 Agent */
  agentId: string
  /** 使用的 parser */
  parserId: string
  /** 出错文件的完整路径 */
  sourcePath: string
  /** 出错文件名（便于在日志里一眼看到） */
  fileName: string
  /** 人话描述：哪个 Agent、哪个文件、哪一段 */
  message: string
  /** 出错时定位到的行号；定位不到为 null */
  line: number | null
}

export interface ParseOutcome {
  /** 是否产出了一个会话。false = 该文件被跳过（不影响任务） */
  ok: boolean
  session: ParsedSession | null
  failure: ParseFailure | null
  issues: ParseIssue[]
  elapsedMs: number
}

export interface ParseFileOptions {
  /** 覆盖默认上限（测试与特殊场景用） */
  limits?: Partial<ParseLimits>
  /** 已知字节数：给了就不用再算一次 */
  bytes?: number
  /** 时钟（测试可注入） */
  now?: () => number
}

/** 最多逐条上报多少个问题，超出只累加计数 */
const MAX_REPORTED_ISSUES = 50

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function byteLength(text: string): number {
  const g = globalThis as unknown as {
    Buffer?: { byteLength?: (value: string, encoding: string) => number }
  }
  if (g.Buffer?.byteLength) return g.Buffer.byteLength(text, 'utf8')
  // 没有 Buffer 时退化成字符数（偏小，只影响边界判断，不影响正确性）
  return text.length
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  const text = String(error)
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

/**
 * 行级体检：找出超长行与超量行。
 *
 * 刻意不把整份文本 split 成数组——几十万行的大文件会多占一份内存。
 * 这里只记录「需要截断的行」的偏移量，正常情况下一个偏移量都没有，
 * 于是原文本原样返回（零拷贝）。
 */
function inspectLines(
  text: string,
  limits: ParseLimits,
  report: (issue: ParseIssue) => void
): { text: string; lineCount: number } {
  const truncations: Array<{ start: number; end: number; line: number }> = []
  let lineNo = 0
  let pos = 0
  /** 行数超限时，文本被截断的位置（该位置之后的行全部丢弃） */
  let cutAt: number | null = null
  const length = text.length

  while (pos <= length) {
    const nl = text.indexOf('\n', pos)
    const lineEnd = nl === -1 ? length : nl
    let contentEnd = lineEnd
    if (contentEnd > pos && text.charCodeAt(contentEnd - 1) === 13) contentEnd -= 1
    lineNo += 1
    if (lineNo > limits.maxLines) {
      report({
        kind: 'too-many-lines',
        line: limits.maxLines,
        message: `行数超过上限 ${limits.maxLines}，尾部行被丢弃`
      })
      cutAt = pos
      break
    }
    if (contentEnd - pos > limits.maxLineChars) {
      truncations.push({ start: pos, end: contentEnd, line: lineNo })
    }
    if (nl === -1) break
    pos = nl + 1
  }

  // 没有超长行、也没有超量行：原样返回（零拷贝）
  if (truncations.length === 0 && cutAt === null) return { text, lineCount: lineNo }

  const parts: string[] = []
  let cursor = 0
  for (const item of truncations) {
    parts.push(text.slice(cursor, item.start))
    parts.push(text.slice(item.start, item.start + limits.maxLineChars))
    cursor = item.end
    report({
      kind: 'truncated-line',
      line: item.line,
      message: `单行超过 ${limits.maxLineChars} 字符，已截断`
    })
  }
  parts.push(text.slice(cursor, cutAt ?? text.length))
  const rebuilt = parts.join('')
  return { text: rebuilt, lineCount: cutAt === null ? lineNo : lineNo - 1 }
}

/**
 * 统一的单文件解析入口。
 *
 * 调用方拿到的永远是 {@link ParseOutcome}：要么有会话，要么有结构化失败原因。
 * 这里永远不会抛异常（除非调用方自己传了非法的 parser 对象）。
 */
export function parseFile(
  parser: SessionParser,
  input: ParseInput,
  options: ParseFileOptions = {}
): ParseOutcome {
  const limits = resolveLimits(options.limits)
  const clock = options.now ?? Date.now
  const started = clock()
  const issues: ParseIssue[] = []
  let dropped = 0

  const report = (issue: ParseIssue): void => {
    if (issues.length < MAX_REPORTED_ISSUES) issues.push(issue)
    else dropped += 1
  }

  const fail = (kind: ParseFailureKind, message: string, line: number | null): ParseOutcome => {
    if (dropped > 0) {
      issues.push({
        kind: 'malformed-line',
        line: null,
        message: `另有 ${dropped} 条同类问题未逐条列出`,
        count: dropped
      })
    }
    return {
      ok: false,
      session: null,
      failure: {
        kind,
        agentId: input.agentId,
        parserId: parser.id,
        sourcePath: input.sourcePath,
        fileName: fileNameOf(input.sourcePath),
        message,
        line
      },
      issues,
      elapsedMs: clock() - started
    }
  }

  const bytes = options.bytes ?? byteLength(input.text)
  if (bytes > limits.maxFileBytes) {
    return fail(
      'too-large',
      `文件体积 ${bytes} 字节超过上限 ${limits.maxFileBytes} 字节，已跳过`,
      null
    )
  }

  if (!input.text.trim()) {
    return fail('empty', '文件为空，没有可解析的内容', null)
  }

  const scanned = inspectLines(input.text, limits, report)

  if (clock() - started >= limits.timeBudgetMs) {
    return fail('timeout', `解析超出时间预算 ${limits.timeBudgetMs} ms`, null)
  }

  let session: ParsedSession | null = null
  try {
    session = parser.parse({
      ...input,
      text: scanned.text,
      maxEvents: limits.maxEvents,
      onIssue: (issue: ParserIssue) => {
        report({ kind: issue.kind, line: issue.line, message: issue.message })
      }
    })
  } catch (error) {
    return fail(
      'crash',
      `解析器抛出未预期异常：${describeError(error)}`,
      lastReportedLine(issues)
    )
  }

  const elapsed = clock() - started
  if (elapsed >= limits.timeBudgetMs) {
    return fail('timeout', `解析耗时 ${elapsed} ms，超过时间预算 ${limits.timeBudgetMs} ms`, null)
  }

  if (!session) {
    return fail('no-session', '没有识别出可归档的会话内容', lastReportedLine(issues))
  }

  if (dropped > 0) {
    issues.push({
      kind: 'malformed-line',
      line: null,
      message: `另有 ${dropped} 条同类问题未逐条列出`,
      count: dropped
    })
  }

  return { ok: true, session, failure: null, issues, elapsedMs: elapsed }
}

/** 最近一次被报告的问题所在行号（用于给「崩在哪」一个线索） */
function lastReportedLine(issues: ParseIssue[]): number | null {
  for (let i = issues.length - 1; i >= 0; i -= 1) {
    if (issues[i].line !== null) return issues[i].line
  }
  return null
}

export interface DecodeResult {
  text: string
  /** 无法解码为 UTF-8 的字节数（按替换字符 U+FFFD 计） */
  invalidBytes: number
}

/**
 * 解码 UTF-8 字节：非法字节不抛错，按 U+FFFD 替换，并报告替换了多少。
 *
 * 别人 App 的会话文件不保证是合法 UTF-8，坏字节必须被当成「数据」而不是「故障」。
 */
export function decodeUtf8(bytes: Uint8Array): DecodeResult {
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const text = decoder.decode(bytes)
  let invalid = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0xfffd) invalid += 1
  }
  return { text, invalidBytes: invalid }
}

export interface ParseBufferInput {
  bytes: Uint8Array
  sourcePath: string
  agentId: string
}

/** 从原始字节解析：解码 → 边界 → 解析器 */
export function parseBuffer(
  parser: SessionParser,
  input: ParseBufferInput,
  options: ParseFileOptions = {}
): ParseOutcome {
  const decoded = decodeUtf8(input.bytes)
  const outcome = parseFile(
    parser,
    { text: decoded.text, sourcePath: input.sourcePath, agentId: input.agentId },
    { ...options, bytes: input.bytes.byteLength }
  )
  if (decoded.invalidBytes > 0) {
    outcome.issues.unshift({
      kind: 'invalid-utf8',
      line: null,
      message: `含 ${decoded.invalidBytes} 个无法解码为 UTF-8 的字节（已替换为 U+FFFD）`
    })
  }
  return outcome
}
