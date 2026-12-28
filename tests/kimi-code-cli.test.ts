import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getParser, parseFile, sniffParser } from '../packages/parsers/src/index'
import { kimiCodeCliParser } from '../packages/parsers/src/kimi-code-cli'
import { listAgentFixtures } from './parser-fixtures'

/**
 * Kimi Code CLI 的会话落盘（本机实测）：
 *   %USERPROFILE%/.kimi-code/sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl
 * 每行一条 wire 事件；用户发言、助手正文、思考、工具调用与结果都在这一个文件里。
 * 样本按真实字段构造（tests/fixtures/parsers/kimi-code-cli），不含真实用户内容。
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MANIFEST = JSON.parse(
  readFileSync(join(ROOT, 'packages/registry/agents/kimi-code-cli.json'), 'utf8')
) as {
  kind: string
  control: string
  capabilities: string[]
  window?: unknown
  discover: Array<{ globs: string[]; parser?: string; companionGlobs?: string[] }>
}

function fixture(name: 'normal.jsonl' | 'malformed.jsonl'): string {
  return readFileSync(join(ROOT, 'tests/fixtures/parsers/kimi-code-cli', name), 'utf8')
}

/** 真实路径形态（Windows 反斜杠） */
function wirePath(slug: string, sessionId: string): string {
  return 'C:\\Users\\demo\\.kimi-code\\sessions\\' + slug + '\\' + sessionId + '\\agents\\main\\wire.jsonl'
}

/** 把 manifest 的 glob 按 sources.ts 的口径转成正则以核对真实路径 */
function globToRegExp(glob: string, home: string): RegExp {
  const expanded = glob.replace(/%USERPROFILE%/g, home).replace(/\\/g, '/')
  let out = '^'
  for (let i = 0; i < expanded.length; i += 1) {
    const char = expanded[i]
    if (char === '*') {
      if (expanded[i + 1] === '*') {
        if (expanded[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(out + '$', 'i')
}

test('Kimi Code CLI 保持 CLI 形态，登记 wire.jsonl 历史来源与解析器', () => {
  assert.equal(MANIFEST.kind, 'cli')
  assert.equal(MANIFEST.control, 'pty')
  assert.deepEqual(MANIFEST.capabilities, ['pty', 'history-jsonl'])
  // 不做窗口接管：没有 window 配置
  assert.equal(MANIFEST.window, undefined)
  assert.equal(MANIFEST.discover.length, 1)
  assert.deepEqual(MANIFEST.discover[0], {
    globs: ['%USERPROFILE%/.kimi-code/sessions/*/*/agents/main/wire.jsonl'],
    // 伴随文件：归档归属判定要读同目录的 state.json（clientKind / visibility），
    // 登记进来才会进 PRIVACY.md 的读取范围表
    companionGlobs: ['%USERPROFILE%/.kimi-code/sessions/*/*/state.json'],
    parser: 'kimi-code-cli'
  })
  assert.equal(getParser('kimi-code-cli'), kimiCodeCliParser)
  assert.equal(kimiCodeCliParser.agentId, 'kimi-code-cli')
})

test('wire.jsonl 嗅探：首行 metadata 认领，不抢其它 Agent 的样本', () => {
  const text = fixture('normal.jsonl')
  assert.equal(kimiCodeCliParser.sniff({ text, sourcePath: wirePath('wd_demo_demo', 'session_1') }), 1)
  assert.equal(sniffParser(text, wirePath('wd_demo_demo', 'session_1'))?.parser.id, 'kimi-code-cli')
  // 首行不是 metadata、是 Kimi 特有的 loop 记录时也能认
  const tail = text.split('\n').slice(1).join('\n')
  assert.ok(kimiCodeCliParser.sniff({ text: tail, sourcePath: wirePath('wd_demo_demo', 'session_1') }) > 0)
  // 非 .jsonl 不认
  assert.equal(kimiCodeCliParser.sniff({ text, sourcePath: 'kimi.txt' }), 0)
  // 坏 JSON 不认
  assert.equal(kimiCodeCliParser.sniff({ text: 'not json', sourcePath: 'a.jsonl' }), 0)
  // 其它 Agent 的正常样本不被误认
  for (const other of listAgentFixtures()) {
    if (other.agentId === 'kimi-code-cli' || other.kind !== 'text') continue
    assert.equal(kimiCodeCliParser.sniff({ text: other.text, sourcePath: other.id }), 0, other.id)
  }
})

test('真实形态 wire 事件归一化：正文、思考、工具调用/结果、用量与工作区', () => {
  const outcome = parseFile(kimiCodeCliParser, {
    text: fixture('normal.jsonl'),
    sourcePath: wirePath('wd_demo_demo', 'session_demo_001'),
    agentId: 'kimi-code-cli'
  })
  assert.equal(outcome.ok, true)
  assert.deepEqual(outcome.issues, [])
  const session = outcome.session!
  assert.equal(session.sourceId, 'session_demo_001')
  assert.equal(session.agentId, 'kimi-code-cli')
  assert.equal(session.title, '检查 Kimi 会话解析')
  // 工作区来自 changeNotifier.snapshot 的工作区 slug 映射
  assert.equal(session.cwd, 'D:/work/demo')
  assert.equal(session.model, 'kimi-k3.1-pro')
  assert.equal(session.startedAt, 1796119200000)
  assert.equal(session.endedAt, 1796119214000)
  // token 取 usage.record（逐回合累加，含缓存写入）
  assert.equal(session.inputTokens, 3210)
  assert.equal(session.outputTokens, 140)
  assert.equal(session.cost, null)
  assert.equal(session.messageCount, 5)

  assert.deepEqual(
    session.events.map((event) => event.type),
    ['message', 'reasoning', 'message', 'tool_call', 'tool_result', 'message', 'message']
  )
  assert.deepEqual(
    session.events.map((event) => event.seq),
    [1, 2, 3, 4, 5, 6, 7]
  )
  assert.equal(session.events[0].role, 'user')
  assert.equal(session.events[0].text, '检查 Kimi 会话解析')
  assert.equal(session.events[1].role, 'assistant')
  assert.equal(session.events[1].text, '先读 wire.jsonl 再确认字段')
  assert.equal(session.events[2].text, '我先看一下文件。')
  assert.equal(session.events[3].toolName, 'read_file')
  assert.deepEqual(session.events[3].payloadRaw, { path: 'D:/work/demo/a.ts' })
  assert.equal(session.events[4].role, 'tool')
  assert.equal(session.events[4].toolName, 'read_file')
  assert.equal(session.events[4].text, 'file body')
  assert.equal(session.events[5].text, '再确认一下结果')
  assert.equal(session.events[6].text, '结果已确认。')

  // 框架注入（日期提醒）不是用户发言；turn.prompt 不重复记一条
  const texts = session.events.map((event) => event.text)
  assert.ok(!texts.some((text) => text.includes('system-reminder')))
  assert.equal(texts.filter((text) => text === '检查 Kimi 会话解析').length, 1)
})

test('同一段 wire 写两遍不多记：tool.call / tool.result 按 toolCallId 去重，工作区按 slug 取', () => {
  const T = 1796119200000
  const text = [
    JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: T, min_protocol_version: '1.5' }),
    JSON.stringify({
      type: 'changeNotifier.snapshot',
      agentId: 'main',
      workspacePrimaryByWorkspace: { wd_a: 'D:/work/a', wd_b: 'D:/work/b' },
      time: T
    }),
    JSON.stringify({
      type: 'context.append_message',
      agentId: 'main',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '第一句' }],
        toolCalls: [],
        origin: { kind: 'user' }
      },
      time: T + 1000
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'tool.call', toolCallId: 'c1', name: 'bash', args: { command: 'ls' }, argsRaw: '{"command":"ls"}' },
      time: T + 2000
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'tool.call', toolCallId: 'c1', name: 'bash', args: { command: 'ls' }, argsRaw: '{"command":"ls"}' },
      time: T + 2100
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'tool.result', toolCallId: 'c1', result: { output: 'a.txt', isError: false } },
      time: T + 3000
    }),
    JSON.stringify({
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'tool.result', toolCallId: 'c1', result: { output: 'a.txt' } },
      time: T + 3100
    })
  ].join('\n')
  const outcome = parseFile(kimiCodeCliParser, {
    text,
    sourcePath: wirePath('wd_b', 'session_dedupe'),
    agentId: 'kimi-code-cli'
  })
  assert.equal(outcome.ok, true)
  const session = outcome.session!
  assert.equal(session.cwd, 'D:/work/b')
  assert.deepEqual(session.events.map((event) => event.type), ['message', 'tool_call', 'tool_result'])
  assert.equal(session.events[1].toolName, 'bash')
  assert.equal(session.events[2].toolName, 'bash')
  assert.equal(session.events[2].text, 'a.txt')
})

test('畸形样本：坏行跳过并定位行号，好行照样解析', () => {
  const outcome = parseFile(kimiCodeCliParser, {
    text: fixture('malformed.jsonl'),
    sourcePath: wirePath('wd_demo_demo', 'session_bad_001'),
    agentId: 'kimi-code-cli'
  })
  assert.equal(outcome.ok, true)
  assert.ok(
    outcome.issues.some((issue) => issue.kind === 'malformed-line' && issue.line === 3),
    JSON.stringify(outcome.issues)
  )
  assert.ok(
    outcome.issues.some((issue) => issue.kind === 'invalid-structure' && issue.line === 4),
    JSON.stringify(outcome.issues)
  )
  const session = outcome.session!
  assert.equal(session.sourceId, 'session_bad_001')
  assert.equal(session.title, '畸形样本第一条')
  assert.equal(session.model, 'kimi-demo')
  assert.equal(session.cwd, null)
  assert.deepEqual(
    session.events.map((event) => event.text),
    ['畸形样本第一条', '坏行之后的好行', '最后一条正常消息']
  )
})

test('事件数上限：超限后停止产出并记录 event-cap', () => {
  const T = 1796119200000
  const lines: string[] = []
  for (let i = 0; i < 30; i += 1) {
    lines.push(
      JSON.stringify({
        type: 'context.append_message',
        agentId: 'main',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '第 ' + i + ' 条' }],
          toolCalls: [],
          origin: { kind: 'user' }
        },
        time: T + i * 1000
      })
    )
  }
  const outcome = parseFile(
    kimiCodeCliParser,
    { text: lines.join('\n'), sourcePath: wirePath('wd_demo_demo', 'session_cap'), agentId: 'kimi-code-cli' },
    { limits: { maxEvents: 5 } }
  )
  assert.equal(outcome.ok, true)
  assert.equal(outcome.session?.events.length, 5)
  assert.ok(outcome.issues.some((issue) => issue.kind === 'event-cap'))
})

test('本机真实 Kimi 会话：manifest 路径可发现，解析出可读正文（无样本时跳过）', (t) => {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const sessionsDir = join(home, '.kimi-code', 'sessions')
  const files: string[] = []
  if (existsSync(sessionsDir)) {
    for (const slug of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!slug.isDirectory() || slug.name.startsWith('.')) continue
      const slugDir = join(sessionsDir, slug.name)
      for (const sid of readdirSync(slugDir, { withFileTypes: true })) {
        if (!sid.isDirectory()) continue
        const candidate = join(slugDir, sid.name, 'agents', 'main', 'wire.jsonl')
        if (existsSync(candidate)) files.push(candidate)
      }
    }
  }
  if (files.length === 0) {
    t.skip('本机没有 Kimi Code CLI 会话目录')
    return
  }
  const pattern = globToRegExp(MANIFEST.discover[0].globs[0], home)
  for (const file of files) {
    // 真实路径落在 manifest 的发现模式里
    assert.match(file.replace(/\\/g, '/'), pattern, file)
    // 不依赖 manifest 也能自动嗅探归属
    const text = readFileSync(file, 'utf8')
    assert.equal(sniffParser(text, file)?.parser.id, 'kimi-code-cli', file)
    const outcome = parseFile(kimiCodeCliParser, { text, sourcePath: file, agentId: 'kimi-code-cli' })
    assert.equal(outcome.ok, true, file + ' ' + JSON.stringify(outcome.failure))
    const session = outcome.session!
    // sessions/<slug>/<sessionId>/agents/main/wire.jsonl
    assert.equal(session.sourceId, basename(dirname(dirname(dirname(file)))), file)
    assert.ok(session.title.trim().length > 0, file + ' 标题为空')
    assert.ok(session.events.length > 0, file + ' 没有事件')
    assert.ok(
      session.events.some(
        (event) => event.type === 'message' && event.role === 'user' && event.text.trim().length > 0
      ),
      file + ' 没有可读的用户消息正文'
    )
    assert.ok(
      session.events.some(
        (event) => event.type === 'message' && event.role === 'assistant' && event.text.trim().length > 0
      ),
      file + ' 没有可读的助手回复正文'
    )
  }
})
