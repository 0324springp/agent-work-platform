import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { getParser } from '../packages/parsers/src/index'
import { archiveSourcePatterns } from '../packages/core/src/privacy'
import type { AgentManifest } from '../packages/core/src/types'
import {
  parseMiniMaxGuiSession,
  type MiniMaxGuiMessageRow,
  type MiniMaxGuiSessionRow
} from '../packages/parsers/src/minimax-code-gui'
import {
  parseChatGptGuiSession,
  type ChatGptGuiItemRow,
  type ChatGptGuiThreadRow
} from '../packages/parsers/src/chatgpt-gui'
import { getInstallGuide } from '../packages/registry/src/install-guides'

function readJson(rel: string): any {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL('../' + rel, import.meta.url)), 'utf8')
  )
}

const PRIVACY_MD = readFileSync(
  fileURLToPath(new URL('../PRIVACY.md', import.meta.url)),
  'utf8'
)

/** registry 里登记的全部 Agent id（直接从 manifest 目录读，避免 JSON import 问题） */
const MANIFEST_IDS: string[] = readdirSync(
  fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))
)
  .filter((name) => name.endsWith('.json'))
  .map(
    (name) =>
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL('../packages/registry/agents/' + name, import.meta.url)),
          'utf8'
        )
      ).id
  )

test('三个 GUI 条目都按 ZCode 形态接入：gui / window / embed / history-sqlite + SQLite 发现 + 窗口特征', () => {
  const expected: Record<string, { pattern: string; capabilities: string[]; sources: number }> = {
    'antigravity-gui': {
      pattern: '%USERPROFILE%/.gemini/antigravity/conversations/*.db',
      capabilities: ['window', 'embed', 'history-sqlite'],
      sources: 1
    },
    'minimax-code-gui': {
      pattern: '%USERPROFILE%/.minimax/v2/sqlite/runtime-state.sqlite',
      capabilities: ['window', 'embed', 'history-sqlite', 'history-jsonl'],
      sources: 2
    },
    'chatgpt-gui': {
      pattern: '%USERPROFILE%/.codex/state_5.sqlite',
      capabilities: ['window', 'embed', 'history-sqlite', 'history-jsonl'],
      sources: 2
    }
  }
  for (const [id, spec] of Object.entries(expected)) {
    const manifest = readJson('packages/registry/agents/' + id + '.json')
    assert.equal(manifest.id, id)
    assert.equal(manifest.kind, 'gui', id + ' 必须是 gui')
    assert.equal(manifest.control, 'window', id + ' 必须走 window 控制')
    assert.deepEqual(manifest.capabilities, spec.capabilities, id)
    assert.equal(manifest.discover.length, spec.sources, id + ' 的发现源数量不对')
    assert.equal(manifest.discover[0].parser, id, id + ' 的首个 parser 与条目 id 对齐')
    assert.ok(manifest.discover[0].globs.includes(spec.pattern), id + ' 的 SQLite 路径与实测不一致')
    assert.ok(manifest.home.length > 0, id + ' 缺少 home 数据目录')
    assert.ok(manifest.installHints.appDataDirs.length > 0, id + ' 缺少 appDataDirs')
    assert.ok(
      manifest.installHints.appPaths.length > 0 || manifest.installHints.registryNames.length > 0,
      id + ' 必须有 appPaths 或 registryNames 才能被安装扫描定位'
    )
    assert.ok(manifest.window.titlePatterns.length > 0, id + ' 缺少 titlePatterns')
    assert.ok(manifest.window.processNames.length > 0, id + ' 缺少 processNames')
  }

  const chatgpt = readJson('packages/registry/agents/chatgpt-gui.json')
  assert.deepEqual(chatgpt.discover[0].companionGlobs, [
    '%USERPROFILE%/.codex/thread_history_1.sqlite'
  ])
  assert.ok(chatgpt.window.titlePatterns.includes('ChatGPT'))
  assert.ok(chatgpt.window.processNames.includes('ChatGPT'))
  // 接管原 chatgpt 条目的压缩 rollout 来源
  assert.equal(chatgpt.discover[1].parser, 'chatgpt-gui-rollout')
  assert.deepEqual(chatgpt.discover[1].globs, [
    '%USERPROFILE%/.codex/sessions/**/*.jsonl.zst',
    '%USERPROFILE%/.codex/archived_sessions/**/*.jsonl.zst'
  ])

  const minimax = readJson('packages/registry/agents/minimax-code-gui.json')
  assert.ok(minimax.window.titlePatterns.includes('MiniMax Code'))
  assert.ok(minimax.window.processNames.includes('MiniMax Code'))
  assert.ok(minimax.installHints.registryNames.includes('MiniMax Code'))
  // 接管原 minimax-code 条目的会话日志来源
  assert.equal(minimax.discover[1].parser, 'minimax-code-gui-jsonl')
  assert.deepEqual(minimax.discover[1].globs, [
    '%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl'
  ])
})

test('minimax-code / chatgpt 两个条目已下线，来源改由 GUI 条目接管', () => {
  // 条目彻底移除：manifest 文件、注册表、安装指引、旧解析器都不再保留
  for (const id of ['minimax-code', 'chatgpt']) {
    assert.equal(
      existsSync(
        fileURLToPath(
          new URL('../packages/registry/agents/' + id + '.json', import.meta.url)
        )
      ),
      false,
      id + ' 的 manifest 必须删除'
    )
    assert.equal(
      MANIFEST_IDS.includes(id),
      false,
      id + ' 必须不在注册表里'
    )
    assert.equal(getInstallGuide(id), null, id + ' 必须不在安装指引里')
    assert.equal(getParser(id), undefined, id + ' 的旧解析器必须注销')
  }

  // 接管：GUI 条目登记了原条目的来源，并注册了对应解析器
  const minimax = readJson('packages/registry/agents/minimax-code-gui.json')
  assert.equal(minimax.discover[1].parser, 'minimax-code-gui-jsonl')
  assert.ok(
    minimax.discover[1].globs.includes(
      '%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl'
    ),
    'MiniMax Code GUI 必须接管原 minimax-code 条目的会话日志来源'
  )
  assert.ok(getParser('minimax-code-gui-jsonl'), '接管后的 MiniMax JSONL 解析器必须注册')

  const chatgpt = readJson('packages/registry/agents/chatgpt-gui.json')
  assert.equal(chatgpt.discover[1].parser, 'chatgpt-gui-rollout')
  for (const glob of chatgpt.discover[1].globs) assert.ok(glob.endsWith('.jsonl.zst'))
  assert.ok(
    chatgpt.discover[1].globs.includes(
      '%USERPROFILE%/.codex/sessions/**/*.jsonl.zst'
    ),
    'ChatGPT GUI 必须接管原 chatgpt 条目的压缩 rollout 来源'
  )
  assert.ok(getParser('chatgpt-gui-rollout'), '接管后的 Codex rollout 解析器必须注册')

  // 其余既有条目一律不动
  const antigravityCli = readJson('packages/registry/agents/antigravity-cli.json')
  assert.equal(antigravityCli.kind, 'cli')
  assert.ok(getParser('antigravity-cli'), 'Antigravity CLI 解析器保持不动')

  // 新的 SQLite 解析器与 antigravity-gui 一样只提供行级纯函数，不注册成文本 parser
  assert.equal(getParser('minimax-code-gui'), undefined)
  assert.equal(getParser('chatgpt-gui'), undefined)
})

test('新增 GUI 条目的读取源（含伴随库）进入 archiveSourcePatterns 与 PRIVACY.md', () => {
  const MANIFESTS: AgentManifest[] = [
    'antigravity-gui',
    'minimax-code-gui',
    'chatgpt-gui'
  ].map((id) => readJson('packages/registry/agents/' + id + '.json'))
  const patterns = archiveSourcePatterns(MANIFESTS).map((item) => item.pattern)
  for (const expected of [
    '%USERPROFILE%/.minimax/v2/sqlite/runtime-state.sqlite',
    '%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl',
    '%USERPROFILE%/.codex/state_5.sqlite',
    '%USERPROFILE%/.codex/thread_history_1.sqlite',
    '%USERPROFILE%/.codex/sessions/**/*.jsonl.zst',
    '%USERPROFILE%/.codex/archived_sessions/**/*.jsonl.zst'
  ]) {
    assert.ok(patterns.includes(expected), 'archiveSourcePatterns 缺少 ' + expected)
    assert.ok(PRIVACY_MD.includes(expected), 'PRIVACY.md 缺少读取模式 ' + expected)
  }
  assert.ok(getInstallGuide('minimax-code-gui'), '缺少 minimax-code-gui 安装指引')
  assert.ok(getInstallGuide('chatgpt-gui'), '缺少 chatgpt-gui 安装指引')

  // GUI 条目已去掉「GUI」后缀，读取范围表里各保留一条（与注册表 name 严格一致）
  const rows = PRIVACY_MD.split(/\r?\n/).filter((line) => line.startsWith('| '))
  const agentNames = rows
    .map((line) => line.split('|')[1]?.trim() ?? '')
    .filter((name) => name && name !== 'Agent' && !name.startsWith('---'))
  assert.equal(agentNames.filter((n) => n === 'MiniMax Code').length, 1, 'PRIVACY.md 中 MiniMax Code 应有且只有一条')
  assert.equal(agentNames.filter((n) => n === 'ChatGPT').length, 1, 'PRIVACY.md 中 ChatGPT 应有且只有一条')
  assert.ok(!agentNames.includes('MiniMax Code GUI'), 'PRIVACY.md 不应再保留 MiniMax Code GUI 后缀')
  assert.ok(!agentNames.includes('ChatGPT GUI'), 'PRIVACY.md 不应再保留 ChatGPT GUI 后缀')
})

test('MiniMax Code GUI SQLite 行解析：过滤合成消息与内部行，解出思考 / 文本 / 工具调用与用量', () => {
  const session: MiniMaxGuiSessionRow = {
    session_id: 'mvs_verify_gui',
    title: '验证 MiniMax GUI',
    workspace_dir: 'D:\\work\\demo',
    created_at_ms: 1797900000000,
    updated_at_ms: 1797900005000,
    session_kind: 'conversation',
    visibility: 'visible',
    archived: 0
  }
  const rows: MiniMaxGuiMessageRow[] = [
    {
      id: 1,
      session_id: 'mvs_verify_gui',
      role: 'user',
      created_at_ms: 1797900000000,
      data_json: JSON.stringify({
        role: 'user',
        msg_content: '<system-reminder>注入提醒</system-reminder>',
        timestamp: 1797900000000
      })
    },
    {
      id: 2,
      session_id: 'mvs_verify_gui',
      role: 'user',
      created_at_ms: 1797900001000,
      data_json: JSON.stringify({
        role: 'user',
        msg_content: '验证 MiniMax GUI 解析',
        timestamp: 1797900001000
      })
    },
    {
      id: 3,
      session_id: 'mvs_verify_gui',
      role: 'assistant',
      created_at_ms: 1797900002000,
      data_json: JSON.stringify({
        role: 'assistant',
        msg_content: '好的',
        thinking_content: '先看文件',
        tool_calls: [
          {
            tool_name: 'read_file',
            tool_call_id: 'c1',
            tool_call_status: 2,
            tool_call_args: '{"path":"a.ts"}'
          }
        ],
        timestamp: 1797900002000
      })
    },
    {
      id: 4,
      session_id: 'mvs_verify_gui',
      role: null,
      created_at_ms: 1797900002500,
      data_json: JSON.stringify({ msg_type: 3, msg_content: '{"eventType":"subagent.execution"}' })
    },
    {
      id: 5,
      session_id: 'mvs_verify_gui',
      role: 'assistant',
      created_at_ms: 1797900003000,
      data_json: JSON.stringify({
        role: 'assistant',
        msg_content: '完成',
        timestamp: 1797900003000
      })
    }
  ]
  const sessionParsed = parseMiniMaxGuiSession(session, rows, {
    model: 'minimax/MiniMax-M3.1-Flash',
    inputTokens: 100,
    outputTokens: 25,
    cost: 0.5
  })
  assert.ok(sessionParsed)
  assert.equal(sessionParsed.sourceId, 'mvs_verify_gui')
  assert.equal(sessionParsed.title, '验证 MiniMax GUI')
  assert.equal(sessionParsed.cwd, 'D:\\work\\demo')
  assert.equal(sessionParsed.model, 'minimax/MiniMax-M3.1-Flash')
  assert.equal(sessionParsed.inputTokens, 100)
  assert.equal(sessionParsed.outputTokens, 25)
  assert.equal(sessionParsed.cost, 0.5)
  assert.equal(sessionParsed.startedAt, 1797900000000)
  assert.equal(sessionParsed.endedAt, 1797900005000)
  assert.equal(sessionParsed.messageCount, 4)
  assert.deepEqual(
    sessionParsed.events.map((event) => event.type),
    ['message', 'reasoning', 'message', 'tool_call', 'message']
  )
  assert.equal(sessionParsed.events[0].text, '验证 MiniMax GUI 解析')
  assert.equal(sessionParsed.events[1].text, '先看文件')
  assert.equal(sessionParsed.events[3].toolName, 'read_file')
  assert.deepEqual(sessionParsed.events[3].payloadRaw, { path: 'a.ts' })
})

test('MiniMax Code GUI 畸形样本与事件上限：坏 JSON 行被跳过并上报，事件数被截断', () => {
  const session: MiniMaxGuiSessionRow = { session_id: 'mvs_bad_gui' }
  const issues: Array<{ line: number | null; message: string }> = []
  const rows: MiniMaxGuiMessageRow[] = [
    { id: 1, session_id: 'mvs_bad_gui', role: 'user', data_json: '{' },
    {
      id: 2,
      session_id: 'mvs_bad_gui',
      role: 'user',
      data_json: JSON.stringify({ role: 'user', msg_content: '好行', timestamp: 1000 })
    }
  ]
  const parsed = parseMiniMaxGuiSession(session, rows, null, {
    onIssue: (issue) => issues.push(issue)
  })
  assert.ok(parsed)
  assert.deepEqual(parsed.events.map((event) => event.type), ['message'])
  assert.ok(issues.some((issue) => issue.message.includes('JSON')))

  let capped = false
  const manyRows: MiniMaxGuiMessageRow[] = [
    rows[1],
    {
      id: 3,
      session_id: 'mvs_bad_gui',
      role: 'user',
      data_json: JSON.stringify({ role: 'user', msg_content: '第二条', timestamp: 2000 })
    }
  ]
  const cappedOutcome = parseMiniMaxGuiSession(session, manyRows, null, {
    maxEvents: 1,
    onIssue: (issue) => {
      if (issue.message.includes('上限')) capped = true
    }
  })
  assert.equal(cappedOutcome?.events.length, 1)
  assert.ok(capped, 'minimax-code-gui 缺少事件上限提示')

  const empty = parseMiniMaxGuiSession(session, [
    { id: 1, session_id: 'mvs_bad_gui', role: null, data_json: '{"msg_type":3}' }
  ])
  assert.equal(empty, null)
})

test('ChatGPT GUI SQLite 行解析：user / reasoning / agent / 命令 / 改文件 / MCP / plan 与路径前缀归一', () => {
  const thread: ChatGptGuiThreadRow = {
    id: 'tg-verify-1',
    title: '验证 ChatGPT GUI',
    cwd: '\\\\?\\D:\\work\\demo',
    model: 'gpt-5.6-luna',
    originator: 'Codex Desktop',
    created_at: 1796658658,
    updated_at: 1796658660
  }
  const ms = 1796658658000
  const item = (
    id: string,
    type: string,
    json: Record<string, unknown>,
    offset: number
  ): ChatGptGuiItemRow => ({
    thread_id: 'tg-verify-1',
    item_id: id,
    rollout_ordinal: offset,
    created_at_ms: ms + offset,
    item_type: type,
    item_json: JSON.stringify(json)
  })
  const items: ChatGptGuiItemRow[] = [
    item('item-1', 'userMessage', {
      type: 'userMessage',
      id: 'item-1',
      content: [{ type: 'text', text: '验证 GUI 解析' }]
    }, 100),
    item('rs_1', 'reasoning', {
      type: 'reasoning',
      id: 'rs_1',
      summary: [],
      content: ['先读文件']
    }, 200),
    item('m1', 'agentMessage', { type: 'agentMessage', id: 'm1', text: '好的' }, 300),
    item('e1', 'commandExecution', {
      type: 'commandExecution',
      id: 'e1',
      command: 'ls',
      cwd: 'D:\\work\\demo',
      status: 'completed',
      aggregatedOutput: 'a.ts',
      exitCode: 0
    }, 400),
    item('f1', 'fileChange', {
      type: 'fileChange',
      id: 'f1',
      changes: [{ path: 'D:\\work\\demo\\a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@' }]
    }, 500),
    item('t1', 'mcpToolCall', {
      type: 'mcpToolCall',
      id: 't1',
      server: 'node_repl',
      tool: 'js',
      status: 'failed',
      arguments: { code: '1+1' },
      result: { content: [{ type: 'text', text: 'No browser is available' }] },
      error: null
    }, 600),
    item('p1', 'plan', { type: 'plan', id: 'p1', text: '# 计划' }, 700),
    item('c1', 'contextCompaction', { type: 'contextCompaction', id: 'c1' }, 800),
    {
      thread_id: 'tg-verify-1',
      item_id: 'bad',
      rollout_ordinal: 900,
      created_at_ms: ms + 900,
      item_type: 'agentMessage',
      item_json: '{'
    }
  ]
  const issues: Array<{ line: number | null; message: string }> = []
  const parsed = parseChatGptGuiSession(thread, items, {
    onIssue: (issue) => issues.push(issue)
  })
  assert.ok(parsed)
  assert.equal(parsed.sourceId, 'tg-verify-1')
  assert.equal(parsed.title, '验证 ChatGPT GUI')
  assert.equal(parsed.cwd, 'D:\\work\\demo')
  assert.equal(parsed.model, 'gpt-5.6-luna')
  assert.equal(parsed.startedAt, 1796658658000)
  assert.equal(parsed.endedAt, 1796658660000)
  assert.equal(parsed.inputTokens, 0)
  assert.equal(parsed.outputTokens, 0)
  assert.equal(parsed.cost, null)
  assert.equal(parsed.messageCount, 4)
  assert.deepEqual(
    parsed.events.map((event) => event.type),
    [
      'message',
      'reasoning',
      'message',
      'tool_call',
      'tool_result',
      'tool_call',
      'file_edit',
      'tool_call',
      'tool_result',
      'message'
    ]
  )
  assert.equal(parsed.events[0].text, '验证 GUI 解析')
  assert.equal(parsed.events[1].text, '先读文件')
  assert.equal(parsed.events[3].toolName, 'command_execution')
  assert.equal(parsed.events[4].text, 'a.ts')
  assert.equal(parsed.events[5].toolName, 'file_change')
  assert.equal(parsed.events[6].text, 'update: D:\\work\\demo\\a.ts')
  assert.deepEqual(parsed.events[6].payloadRaw, {
    path: 'D:\\work\\demo\\a.ts',
    kind: 'update'
  })
  assert.equal(parsed.events[7].toolName, 'node_repl.js')
  assert.equal(parsed.events[8].text, 'No browser is available')
  assert.equal(parsed.events[9].text, '# 计划')
  assert.ok(issues.some((issue) => issue.message.includes('item_json')))
})

test('ChatGPT GUI 事件上限：超过上限的事件被截断并上报', () => {
  const thread: ChatGptGuiThreadRow = { id: 'tg-cap', created_at: 1796658658 }
  const items: ChatGptGuiItemRow[] = Array.from({ length: 5 }, (_, i) => ({
    thread_id: 'tg-cap',
    item_id: 'tu' + i,
    rollout_ordinal: i,
    created_at_ms: 1796658658000 + i,
    item_type: 'userMessage',
    item_json: JSON.stringify({
      type: 'userMessage',
      id: 'tu' + i,
      content: [{ type: 'text', text: '第 ' + i + ' 条' }]
    })
  }))
  let capped = false
  const parsed = parseChatGptGuiSession(thread, items, {
    maxEvents: 2,
    onIssue: (issue) => {
      if (issue.message.includes('上限')) capped = true
    }
  })
  assert.equal(parsed?.events.length, 2)
  assert.ok(capped, 'chatgpt-gui 缺少事件上限提示')
})
