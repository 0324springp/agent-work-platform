import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { getParser, parseFile, sniffParser } from '../packages/parsers/src/index'
import { antigravityCliParser } from '../packages/parsers/src/antigravity-cli'
import { parseAntigravityGuiSession, type AntigravityGuiStepRow } from '../packages/parsers/src/antigravity-gui'
import { minimaxCodeGuiJsonlParser } from '../packages/parsers/src/minimax-code-gui'
import { chatGptGuiRolloutParser } from '../packages/parsers/src/chatgpt-gui'

function readJson(rel: string): any {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL('../' + rel, import.meta.url)), 'utf8')
  )
}

function readGuiRows(name: 'normal' | 'malformed'): {
  sessions: any[]
  steps: AntigravityGuiStepRow[]
} {
  return readJson('tests/fixtures/parsers/antigravity-gui/' + name + '.json')
}

test('Antigravity GUI 走 ZCode 式 SQLite 窗口接入，CLI 独立注册且不共享扫描路径', () => {
  const cli = readJson('packages/registry/agents/antigravity-cli.json')
  const gui = readJson('packages/registry/agents/antigravity-gui.json')

  assert.equal(cli.kind, 'cli')
  assert.equal(cli.discover[0].parser, 'antigravity-cli')
  assert.ok(cli.discover[0].globs[0].includes('/.gemini/antigravity-cli/brain/'))
  assert.equal(getParser('antigravity-cli'), antigravityCliParser)

  assert.equal(gui.kind, 'gui')
  assert.equal(gui.control, 'window')
  assert.deepEqual(gui.capabilities, ['window', 'embed', 'history-sqlite'])
  assert.equal(gui.discover[0].parser, 'antigravity-gui')
  assert.equal(
    gui.discover[0].globs[0],
    '%USERPROFILE%/.gemini/antigravity/conversations/*.db'
  )
  assert.ok(gui.home.length > 0)
  assert.ok(gui.installHints.appDataDirs.length > 0)
  assert.ok(gui.installHints.appPaths.length > 0)
  assert.ok(gui.window.titlePatterns.includes('Antigravity'))
  assert.ok(gui.window.processNames.includes('Antigravity'))
  assert.notDeepEqual(cli.discover[0].globs, gui.discover[0].globs)
  assert.equal(getParser('antigravity-gui'), undefined)
  assert.equal(typeof parseAntigravityGuiSession, 'function')
})

test('Antigravity CLI 转录：抽出 USER_REQUEST、保留工具与 token，并从路径取会话 id', () => {
  const text = [
    JSON.stringify({
      step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
      created_at: '2026-12-06T08:00:00.000Z',
      content: '<USER_REQUEST>\n验证 CLI 解析\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-06T08:00:00.000Z.\n</ADDITIONAL_METADATA>'
    }),
    JSON.stringify({
      step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE',
      created_at: '2026-12-06T08:00:01.000Z', model: 'gemini-demo',
      input_tokens: 10, output_tokens: 4, cache_read_tokens: 5,
      thinking: '先读文件',
      tool_calls: [{ name: 'read_file', args: { Path: 'D:/work/demo/a.ts' } }]
    }),
    JSON.stringify({
      step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE',
      created_at: '2026-12-06T08:00:02.000Z', content: '工具输出内容'
    }),
    JSON.stringify({
      step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE',
      created_at: '2026-12-06T08:00:03.000Z', model: 'gemini-demo',
      input_tokens: 20, output_tokens: 6, content: '处理完成'
    })
  ].join('\n')
  const sourcePath =
    'C:\\Users\\demo\\.gemini\\antigravity-cli\\brain\\conv-123\\.system_generated\\logs\\transcript_full.jsonl'
  assert.equal(antigravityCliParser.sniff({ text, sourcePath }), 1)
  const outcome = parseFile(antigravityCliParser, {
    text, sourcePath, agentId: 'antigravity-cli'
  })
  assert.equal(outcome.ok, true)
  const session = outcome.session!
  assert.equal(session.sourceId, 'conv-123')
  assert.equal(session.title, '验证 CLI 解析')
  assert.equal(session.model, 'gemini-demo')
  assert.equal(session.inputTokens, 35)
  assert.equal(session.outputTokens, 10)
  assert.deepEqual(
    session.events.map((event) => event.type),
    ['message', 'reasoning', 'tool_call', 'tool_result', 'message']
  )
  assert.equal(session.events[0].text, '验证 CLI 解析')
  assert.equal(session.events[2].toolName, 'read_file')
})

test('Antigravity GUI SQLite 行快照：解出 protobuf 步骤、工具调用与输出', () => {
  const payload = readGuiRows('normal')
  const session = parseAntigravityGuiSession(payload.sessions[0], payload.steps)
  assert.ok(session)
  assert.equal(session.sourceId, 'ag-gui-fixture-1')
  assert.equal(session.title, '验证 GUI SQLite 解析')
  assert.equal(session.cwd, null)
  assert.equal(session.model, null)
  assert.equal(session.startedAt, 1764573600000)
  assert.equal(session.endedAt, 1764573603000)
  assert.equal(session.messageCount, 4)
  assert.deepEqual(
    session.events.map((event) => event.type),
    ['message', 'reasoning', 'message', 'tool_call', 'tool_result', 'message']
  )
  assert.equal(session.events[0].text, '验证 GUI SQLite 解析')
  assert.equal(session.events[1].text, '先读文件')
  assert.equal(session.events[3].toolName, 'read_file')
  assert.deepEqual(session.events[3].payloadRaw, { Path: 'D:/work/demo/a.ts' })
  assert.equal(session.events[4].toolName, 'read_file')
  assert.equal(session.events[4].text, '工具输出内容')
  assert.equal(session.events[5].text, '处理完成')
})

test('Antigravity GUI 畸形样本：坏步骤被跳过，后续正常步骤照常解析', () => {
  const payload = readGuiRows('malformed')
  const issues: Array<{ line: number | null; message: string }> = []
  const session = parseAntigravityGuiSession(payload.sessions[0], payload.steps, {
    onIssue: (issue) => issues.push(issue)
  })
  assert.ok(session)
  assert.equal(session.sourceId, 'ag-gui-bad-1')
  assert.deepEqual(
    session.events.map((event) => event.type),
    ['message', 'error', 'message']
  )
  assert.equal(session.events[0].text, '正常的第一条')
  assert.equal(session.events[1].text, 'API error fixture')
  assert.equal(session.events[2].text, '坏行之后的好行')
  assert.ok(issues.length >= 1)
  assert.ok(issues.some((issue) => issue.message.includes('protobuf')))
})

test('MiniMax Code GUI 接管会话日志：目录名解码 session id，过滤合成用户消息并累计用量', () => {
  const encoded = Buffer.from('mvs_verify_001', 'utf8').toString('base64url')
  const sourcePath =
    'C:\\Users\\demo\\.minimax\\v2\\sessions\\2026\\12\\01\\10-00-00-000-session_' +
    encoded + '\\messages.jsonl'
  const ts = Date.parse('2026-12-06T09:00:00.000Z')
  const text = [
    JSON.stringify({
      message_id: 'u0', turn_id: 't0',
      message: {
        role: 'user', content: [{ type: 'text', text: '<system-reminder>注入提醒</system-reminder>' }],
        timestamp: ts
      }
    }),
    JSON.stringify({
      message_id: 'u1', turn_id: 't1',
      message: { role: 'user', content: [{ type: 'text', text: '验证 MiniMax 解析' }], timestamp: ts + 1000 }
    }),
    JSON.stringify({
      message_id: 'a1', turn_id: 't1',
      message: {
        role: 'assistant', model: 'MiniMax-M3.1-Flash',
        content: [
          { type: 'thinking', thinking: '先看文件' },
          { type: 'text', text: '好的' },
          { type: 'toolCall', id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } }
        ],
        usage: { input: 100, output: 25, cost: { total: 0.25 } },
        timestamp: ts + 2000
      }
    }),
    JSON.stringify({
      message_id: 'r1', turn_id: 't1',
      message: {
        role: 'toolResult', toolCallId: 'c1', toolName: 'read_file',
        content: [{ type: 'text', text: 'file body' }], timestamp: ts + 3000
      }
    }),
    JSON.stringify({
      message_id: 'c2', turn_id: 't1',
      message: { role: 'custom', customType: 'todo_reminder', display: false, content: [], timestamp: ts + 4000 }
    }),
    JSON.stringify({
      message_id: 'a2', turn_id: 't1',
      message: {
        role: 'assistant', model: 'MiniMax-M3.1-Flash',
        content: [{ type: 'text', text: '完成' }],
        usage: { input: 30, output: 5, cost: { total: 0.5 } },
        timestamp: ts + 5000
      }
    })
  ].join('\n')
  assert.equal(minimaxCodeGuiJsonlParser.id, 'minimax-code-gui-jsonl')
  assert.equal(minimaxCodeGuiJsonlParser.agentId, 'minimax-code-gui')
  assert.equal(minimaxCodeGuiJsonlParser.sniff({ text, sourcePath }), 1)
  const outcome = parseFile(minimaxCodeGuiJsonlParser, {
    text, sourcePath, agentId: 'minimax-code-gui'
  })
  assert.equal(outcome.ok, true)
  const session = outcome.session!
  assert.equal(session.agentId, 'minimax-code-gui')
  assert.equal(session.sourceId, 'mvs_verify_001')
  assert.equal(session.title, '验证 MiniMax 解析')
  assert.equal(session.cwd, null)
  assert.equal(session.model, 'MiniMax-M3.1-Flash')
  assert.equal(session.inputTokens, 130)
  assert.equal(session.outputTokens, 30)
  assert.equal(session.cost, 0.75)
  assert.deepEqual(
    session.events.map((event) => event.type),
    ['message', 'reasoning', 'message', 'tool_call', 'tool_result', 'message']
  )
  assert.equal(session.events[0].text, '验证 MiniMax 解析')
})

test('ChatGPT GUI 接管压缩 rollout：只认 .jsonl.zst，与 Codex 未压缩源不重叠', () => {
  const codex = readJson('packages/registry/agents/codex.json')
  const chatgpt = readJson('packages/registry/agents/chatgpt-gui.json')
  for (const glob of codex.discover[0].globs) assert.ok(glob.endsWith('.jsonl'))
  const rolloutGlobs = chatgpt.discover[1].globs
  for (const glob of rolloutGlobs) assert.ok(glob.endsWith('.jsonl.zst'))
  assert.equal(chatgpt.discover[1].parser, 'chatgpt-gui-rollout')
  assert.ok(chatgpt.description.includes('不读取浏览器'))
  // 两个来源按扩展名分流，glob 不重叠：同一段对话不会进两次归档
  for (const glob of rolloutGlobs) {
    for (const codexGlob of codex.discover[0].globs) {
      assert.notEqual(glob, codexGlob)
    }
  }

  const text = [
    JSON.stringify({ timestamp: '2026-12-06T10:00:00.000Z', type: 'session_meta', payload: { id: 'cg-test', cwd: 'D:/work/demo' } }),
    JSON.stringify({ timestamp: '2026-12-06T10:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: '验证 ChatGPT' } }),
    JSON.stringify({ timestamp: '2026-12-06T10:00:02.000Z', type: 'event_msg', payload: { type: 'agent_message', message: '收到' } })
  ].join('\n')
  assert.equal(chatGptGuiRolloutParser.id, 'chatgpt-gui-rollout')
  assert.equal(chatGptGuiRolloutParser.agentId, 'chatgpt-gui')
  assert.equal(chatGptGuiRolloutParser.sniff({ text, sourcePath: 'rollout-x.jsonl.zst' }), 1)
  // 未压缩的 .jsonl 归 Codex CLI 条目，本解析器不接
  assert.equal(chatGptGuiRolloutParser.sniff({ text, sourcePath: 'rollout-x.jsonl' }), 0)
  assert.equal(sniffParser(text, 'rollout-x.jsonl.zst')?.parser.id, 'chatgpt-gui-rollout')
  assert.equal(sniffParser(text, 'rollout-x.jsonl')?.parser.id, 'codex')
  const outcome = parseFile(chatGptGuiRolloutParser, {
    text, sourcePath: 'D:/u/.codex/sessions/2026/12/06/rollout-x.jsonl.zst', agentId: 'chatgpt-gui'
  })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.session!.agentId, 'chatgpt-gui')
  assert.equal(outcome.session!.sourceId, 'cg-test')
  assert.equal(outcome.session!.title, '验证 ChatGPT')
  assert.equal(outcome.session!.cwd, 'D:/work/demo')
  assert.equal(outcome.session!.events.length, 2)
})

test('四个新解析器都遵守事件数上限并记录 event-cap', () => {
  const ts = Date.parse('2026-12-06T11:00:00.000Z')
  const builders: Record<string, () => string> = {
    'antigravity-cli': () =>
      Array.from({ length: 30 }, (_, i) =>
        JSON.stringify({
          step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
          created_at: '2026-12-06T11:00:00.000Z',
          content: '<USER_REQUEST>第 ' + i + ' 条</USER_REQUEST>'
        })
      ).join('\n'),
    'minimax-code-gui-jsonl': () =>
      Array.from({ length: 30 }, (_, i) =>
        JSON.stringify({
          message_id: 'm' + i, turn_id: 't',
          message: { role: 'user', content: [{ type: 'text', text: '第 ' + i + ' 条' }], timestamp: ts }
        })
      ).join('\n'),
    'chatgpt-gui-rollout': () =>
      Array.from({ length: 30 }, (_, i) =>
        JSON.stringify({
          timestamp: '2026-12-06T11:00:00.000Z', type: 'event_msg',
          payload: { type: 'user_message', message: '第 ' + i + ' 条' }
        })
      ).join('\n')
  }
  for (const [agentId, build] of Object.entries(builders)) {
    const parser = getParser(agentId)
    assert.ok(parser, agentId + ' 未注册')
    const outcome = parseFile(
      parser,
      {
        text: build(),
        sourcePath:
          'D:/agent/' +
          agentId +
          '/many' +
          (agentId === 'chatgpt-gui-rollout' ? '.jsonl.zst' : '.jsonl'),
        agentId
      },
      { limits: { maxEvents: 5 } }
    )
    assert.equal(outcome.ok, true, agentId)
    assert.equal(outcome.session?.events.length, 5, agentId)
    assert.ok(
      outcome.issues.some((issue) => issue.kind === 'event-cap'),
      agentId + ' 缺少 event-cap 记录'
    )
  }

  const gui = readGuiRows('normal')
  const repeated: AntigravityGuiStepRow[] = []
  for (let round = 0; round < 3; round += 1) {
    for (const step of gui.steps) {
      repeated.push({ ...step, idx: repeated.length })
    }
  }
  let capped = false
  const guiOutcome = parseAntigravityGuiSession(gui.sessions[0], repeated, {
    maxEvents: 5,
    onIssue: (issue) => {
      if (issue.message.includes('上限')) capped = true
    }
  })
  assert.equal(guiOutcome?.events.length, 5)
  assert.ok(capped, 'antigravity-gui 缺少事件上限提示')
})
