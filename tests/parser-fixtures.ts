/**
 * 解析样本集的公共装载与基线摘要。
 *
 * 这里只做三件事：
 *   1. 把 tests/fixtures/parsers 下的样本读成统一形状；
 *   2. 跑一遍解析（文本类走 parseFile，SQLite 类走行级解析）；
 *   3. 产出一份**确定性**的摘要，供基线文件比对。
 *
 * 确定性是基线机制能用的前提，所以摘要里不放：
 *   · 绝对路径（换机器就变）
 *   · 耗时（每次都不一样）
 *   · 回退标题里的本地化日期 → 统一归一成 '<fallback>'
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  getParser,
  parseFile,
  parseAntigravityGuiSession,
  parseOpenCodeSession,
  parseZCodeSession,
  type AntigravityGuiSessionRow,
  type AntigravityGuiStepRow,
  type OpenCodeMessageRow,
  type OpenCodeSessionRow,
  type ParseIssue,
  type ParseOutcome,
  type ParsedSession,
  type ZCodeMessageRow,
  type ZCodePartRow,
  type ZCodeSessionRow
} from '../packages/parsers/src/index.ts'

/** JSONL / 文本来源的 Agent */
export const TEXT_AGENTS = [
  'claude-code',
  'codex',
  'gemini',
  'copilot',
  'pi',
  'dsh',
  'workbuddy',
  'qoder',
  'antigravity-cli',
  'minimax-code-gui-jsonl',
  'chatgpt-gui-rollout',
  'kimi-code-cli'
] as const

/** SQLite 来源的 Agent（行快照形式的样本） */
export const ROWS_AGENTS = ['opencode', 'zcode', 'antigravity-gui'] as const

export type TextAgent = (typeof TEXT_AGENTS)[number]
export type RowsAgent = (typeof ROWS_AGENTS)[number]

export function fixtureRoot(): string {
  return join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'parsers')
}

export interface Fixture {
  /** 相对样本根目录的 id，如 claude-code/normal.jsonl */
  id: string
  agentId: string
  kind: 'text' | 'rows'
  fileName: string
  text: string
}

function readFixture(agentId: string, fileName: string, kind: 'text' | 'rows'): Fixture {
  const path = join(fixtureRoot(), agentId, fileName)
  return {
    id: agentId + '/' + fileName,
    agentId,
    kind,
    fileName,
    text: readFileSync(path, 'utf8')
  }
}

/** 每个 Agent 的正常样本 + 畸形样本 */
export function listAgentFixtures(): Fixture[] {
  const out: Fixture[] = []
  for (const agentId of TEXT_AGENTS) {
    out.push(readFixture(agentId, 'normal.jsonl', 'text'))
    out.push(readFixture(agentId, 'malformed.jsonl', 'text'))
  }
  for (const agentId of ROWS_AGENTS) {
    out.push(readFixture(agentId, 'normal.json', 'rows'))
    out.push(readFixture(agentId, 'malformed.json', 'rows'))
  }
  return out
}

/** 跨 Agent 的极端输入（对每个文本 parser 都要试一遍） */
export function listEdgeFixtures(): Fixture[] {
  const dir = join(fixtureRoot(), '_edge')
  const out: Fixture[] = []
  for (const fileName of readdirSync(dir).sort()) {
    if (!fileName.endsWith('.jsonl')) continue
    out.push({
      id: '_edge/' + fileName,
      agentId: '_edge',
      kind: 'text',
      fileName,
      text: readFileSync(join(dir, fileName), 'utf8')
    })
  }
  return out
}

/* ------------------------------ 解析与摘要 ------------------------------ */

export interface SessionSummary {
  sourceId: string | null
  title: string
  cwd: string | null
  model: string | null
  startedAt: number
  endedAt: number | null
  inputTokens: number
  outputTokens: number
  cost: number | null
  messageCount: number
  eventCount: number
  eventTypes: string[]
  toolNames: string[]
}

export interface FixtureSummary {
  /** session = 解析出内容；failed = 被跳过（带失败原因） */
  outcome: 'session' | 'failed'
  failureKind: string | null
  issueKinds: string[]
  session: SessionSummary | null
}

/** 回退标题里带本地化日期，统一归一，避免基线随机器/语言变化 */
const FALLBACK_TITLE =
  /^(pi|Claude Code|Codex|Gemini CLI|Copilot CLI|deepseekHarness|WorkBuddy|Qoder 子代理|Qoder|OpenCode|ZCode|Antigravity CLI|Antigravity GUI|MiniMax Code GUI|ChatGPT GUI|Kimi Code CLI) · .+$/

export function normalizeTitle(title: string): string {
  return FALLBACK_TITLE.test(title) ? '<fallback>' : title
}

export function summarizeSession(session: ParsedSession): SessionSummary {
  return {
    sourceId: session.sourceId,
    title: normalizeTitle(session.title),
    cwd: session.cwd,
    model: session.model,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    inputTokens: session.inputTokens,
    outputTokens: session.outputTokens,
    cost: session.cost,
    messageCount: session.messageCount,
    eventCount: session.events.length,
    eventTypes: session.events.map((event) => event.type),
    toolNames: session.events
      .filter((event) => event.type === 'tool_call' || event.type === 'tool_result')
      .map((event) => event.toolName ?? '<none>')
  }
}

export function summarize(outcome: ParseOutcome): FixtureSummary {
  const issueKinds = [...new Set(outcome.issues.map((issue: ParseIssue) => issue.kind))].sort()
  return {
    outcome: outcome.ok ? 'session' : 'failed',
    failureKind: outcome.failure ? outcome.failure.kind : null,
    issueKinds,
    session: outcome.session ? summarizeSession(outcome.session) : null
  }
}

/** 文本类样本：走统一解析边界 */
export function parseTextFixture(fixture: Fixture): ParseOutcome {
  const parser = getParser(fixture.agentId)
  if (!parser) throw new Error('没有注册 parser：' + fixture.agentId)
  return parseFile(parser, {
    text: fixture.text,
    sourcePath: join(fixtureRoot(), fixture.id),
    agentId: fixture.agentId
  })
}

/** SQLite 类样本：把行快照喂给行级解析器 */
export function parseRowsFixture(fixture: Fixture): ParseOutcome {
  const payload = JSON.parse(fixture.text) as {
    sessions: (OpenCodeSessionRow & ZCodeSessionRow & AntigravityGuiSessionRow)[]
    messages: (OpenCodeMessageRow & ZCodeMessageRow & { sessionId?: string; id?: string })[]
    parts?: ZCodePartRow[]
    usage?: Record<string, { input: number; output: number; cost: number }>
    steps?: AntigravityGuiStepRow[]
  }
  const issues: ParseIssue[] = []
  const sourcePath = join(fixtureRoot(), fixture.id)
  const session = payload.sessions[0]
  if (!session) {
    return {
      ok: false,
      session: null,
      failure: {
        kind: 'no-session',
        agentId: fixture.agentId,
        parserId: fixture.agentId,
        sourcePath,
        fileName: fixture.fileName,
        message: '样本里没有会话行',
        line: null
      },
      issues,
      elapsedMs: 0
    }
  }
  const onIssue = (issue: { line: number | null; message: string }): void => {
    issues.push({ kind: 'malformed-row', line: issue.line, message: issue.message })
  }

  let parsed: ParsedSession | null = null
  if (fixture.agentId === 'antigravity-gui') {
    parsed = parseAntigravityGuiSession(
      session as AntigravityGuiSessionRow,
      payload.steps ?? [],
      { onIssue }
    )
  } else if (fixture.agentId === 'opencode') {
    parsed = parseOpenCodeSession(
      session as OpenCodeSessionRow,
      payload.messages as OpenCodeMessageRow[],
      onIssue
    )
  } else {
    const parts = payload.parts ?? []
    parsed = parseZCodeSession(
      session as ZCodeSessionRow,
      payload.messages as ZCodeMessageRow[],
      (messageId) =>
        parts.filter((part) => part.message_id === messageId || (part as { messageId?: string }).messageId === messageId),
      payload.usage?.[session.id] ?? null,
      onIssue
    )
  }

  if (!parsed) {
    return {
      ok: false,
      session: null,
      failure: {
        kind: 'no-session',
        agentId: fixture.agentId,
        parserId: fixture.agentId,
        sourcePath,
        fileName: fixture.fileName,
        message: '没有识别出可归档的会话内容',
        line: null
      },
      issues,
      elapsedMs: 0
    }
  }
  return { ok: true, session: parsed, failure: null, issues, elapsedMs: 0 }
}

export function parseFixture(fixture: Fixture): ParseOutcome {
  return fixture.kind === 'text' ? parseTextFixture(fixture) : parseRowsFixture(fixture)
}

/** 样本 → 期望解析结果（基线条目） */
export function summarizeFixture(fixture: Fixture): FixtureSummary {
  return summarize(parseFixture(fixture))
}

/* ------------------------------ 基线文件 ------------------------------ */

export const BASELINE_FILE = join(fixtureRoot(), 'baseline.json')

export interface Baseline {
  fixtures: Record<string, FixtureSummary>
}

export function readBaseline(): Baseline {
  return JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Baseline
}

/** 极简深比较：返回所有不一致的路径，便于测试里打印差异 */
export function diffValues(
  expected: unknown,
  actual: unknown,
  path = ''
): Array<{ path: string; expected: unknown; actual: unknown }> {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return [{ path, expected: '长度 ' + expected.length, actual: '长度 ' + actual.length }]
    }
    return expected.flatMap((item, index) =>
      diffValues(item, actual[index], path + '[' + index + ']')
    )
  }
  if (
    expected &&
    actual &&
    typeof expected === 'object' &&
    typeof actual === 'object' &&
    !Array.isArray(expected) &&
    !Array.isArray(actual)
  ) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort()
    return keys.flatMap((key) =>
      diffValues(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
        path ? path + '.' + key : key
      )
    )
  }
  if (expected === actual) return []
  return [{ path, expected, actual }]
}
