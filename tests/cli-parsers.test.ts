import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claudeCodeParser } from '../packages/parsers/src/claude-code'
import { geminiParser } from '../packages/parsers/src/gemini'
import { copilotParser } from '../packages/parsers/src/copilot'
import { sniffParser } from '../packages/parsers/src/index'

/**
 * 三个 CLI Agent 的会话样本都按本机真实文件裁剪（去掉路径 / 业务内容），
 * 字段结构与线上一致：Claude Code 是 ~/.claude/projects 的 JSONL，
 * Gemini 是 ~/.gemini/tmp/<项目>/chats 的检查点，Copilot 是 session-state 的事件流。
 */
const CLAUDE_SAMPLE = [
  JSON.stringify({ type: 'mode', mode: 'normal', sessionId: 'cc-1' }),
  JSON.stringify({
    type: 'system',
    subtype: 'init',
    cwd: 'D:/work/demo',
    model: 'claude-sonnet-4',
    version: '2.1.334',
    timestamp: '2026-12-02T11:00:00.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({
    type: 'user',
    cwd: 'D:/work/demo',
    message: { role: 'user', content: '帮我装个依赖' },
    timestamp: '2026-12-02T11:00:01.000Z',
    sessionId: 'cc-1',
    isMeta: false,
    isSidechain: false
  }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-4[1m]',
      content: [
        { type: 'thinking', thinking: '先看包管理器' },
        { type: 'text', text: '好的' },
        { type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'npm i left-pad' } }
      ],
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 50,
        cache_creation_input_tokens: 10
      }
    },
    timestamp: '2026-12-02T11:00:02.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'added 1 package' }]
    },
    timestamp: '2026-12-02T11:00:03.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({
    type: 'attachment',
    attachment: { type: 'environment', snapshot: { workingDirectory: 'D:/work/demo' } },
    rendered: [{ content: '<system-reminder># Environment</system-reminder>' }],
    timestamp: '2026-12-02T11:00:04.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({
    type: 'user',
    isSidechain: true,
    message: { role: 'user', content: '子代理的旁支消息' },
    timestamp: '2026-12-02T11:00:05.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({
    type: 'user',
    isMeta: true,
    message: { role: 'user', content: '框架合成的提示' },
    timestamp: '2026-12-02T11:00:06.000Z',
    sessionId: 'cc-1'
  }),
  JSON.stringify({ type: 'ai-title', aiTitle: '装依赖', sessionId: 'cc-1' }),
  JSON.stringify({
    type: 'cost-state',
    sessionId: 'cc-1',
    totalCostUSD: 0.42,
    modelUsage: { 'claude-sonnet-4': { inputTokens: 160, outputTokens: 20 } }
  })
].join('\n')

const GEMINI_SAMPLE = [
  JSON.stringify({
    sessionId: 'gm-1',
    projectHash: 'proj-1',
    startTime: '2026-12-02T11:34:35.248Z',
    lastUpdated: '2026-12-02T11:34:52.615Z',
    kind: 'main'
  }),
  JSON.stringify({
    id: 'm1',
    timestamp: '2026-12-02T11:34:35.249Z',
    type: 'user',
    content: [
      {
        text: [
          '<session_context>',
          'This is the Gemini CLI.',
          '- **Workspace Directories:**',
          '  - D:\\work\\demo',
          '- **Directory Structure:**',
          'D:\\work\\demo'
        ].join('\n')
      }
    ]
  }),
  JSON.stringify({ $set: { lastUpdated: '2026-12-02T11:34:35.250Z' } }),
  JSON.stringify({
    id: 'm2',
    timestamp: '2026-12-02T11:34:48.306Z',
    type: 'user',
    content: [{ text: '当前是什么模型' }]
  }),
  JSON.stringify({
    id: 'm3',
    timestamp: '2026-12-02T11:34:52.615Z',
    type: 'gemini',
    content: '我是 Gemini CLI',
    thoughts: [
      { subject: '', description: 'The' },
      { subject: '', description: 'user' },
      { subject: '', description: 'is' },
      { subject: '', description: 'asking' }
    ],
    model: 'gemini-3-pro',
    tokens: { input: 13169, output: 30, cached: 0, thoughts: 91, tool: 0, total: 13290 }
  })
].join('\n')

const COPILOT_SAMPLE = [
  JSON.stringify({
    type: 'session.start',
    data: {
      sessionId: 'cp-1',
      version: 1,
      producer: 'copilot-agent',
      copilotVersion: '1.0.118',
      startTime: '2026-12-02T13:31:09.125Z',
      context: { cwd: 'D:/work/demo', gitRoot: 'D:/work/demo', branch: 'main' }
    },
    id: 'e1',
    timestamp: '2026-12-02T13:31:09.359Z'
  }),
  JSON.stringify({
    type: 'session.model_change',
    data: { previousModel: 'auto', newModel: 'auto' },
    id: 'e2',
    timestamp: '2026-12-02T13:31:16.270Z'
  }),
  JSON.stringify({
    type: 'session.auto_mode_resolved',
    data: { chosenModel: 'mai-code-2-flash', autoTier: 'balance' },
    id: 'e3',
    timestamp: '2026-12-02T13:33:05.956Z'
  }),
  JSON.stringify({
    type: 'user.message',
    data: {
      content: '你好',
      hasSubmittedTask: true,
      transformedContent: '<current_datetime>2026-12-02T21:33:06.065+08:00</current_datetime>\n\n你好'
    },
    id: 'e4',
    timestamp: '2026-12-02T13:33:06.067Z'
  }),
  JSON.stringify({
    type: 'system.message',
    data: { role: 'system', content: 'You are the GitHub Copilot CLI.' },
    id: 'e5',
    timestamp: '2026-12-02T13:33:06.080Z'
  }),
  JSON.stringify({
    type: 'assistant.message',
    data: {
      messageId: 'm1',
      model: 'mai-code-2-flash',
      content: '你好，有什么可以帮你？',
      toolRequests: [],
      outputTokens: 11
    },
    id: 'e6',
    timestamp: '2026-12-02T13:34:01.700Z'
  }),
  JSON.stringify({
    type: 'session.usage_record',
    data: {
      usage: {
        model: 'mai-code-2-flash',
        inputTokens: 19858,
        outputTokens: 11,
        cacheReadTokens: 1536
      }
    },
    id: 'e7',
    timestamp: '2026-12-02T13:34:01.750Z'
  }),
  JSON.stringify({
    type: 'assistant.turn_end',
    data: { turnId: '0' },
    id: 'e8',
    timestamp: '2026-12-02T13:34:01.783Z'
  }),
  JSON.stringify({
    type: 'assistant.message',
    data: {
      phase: 'tool_use',
      content: '',
      toolRequests: [
        { toolCallId: 't1', toolName: 'powershell', arguments: { command: 'Get-ChildItem' } }
      ]
    },
    id: 'e9',
    timestamp: '2026-12-02T13:34:02.000Z'
  })
].join('\n')

test('三个 CLI 的嗅探器互相不抢', () => {
  assert.equal(claudeCodeParser.sniff({ text: CLAUDE_SAMPLE, sourcePath: 'a.jsonl' }), 1)
  assert.equal(geminiParser.sniff({ text: GEMINI_SAMPLE, sourcePath: 'b.jsonl' }), 1)
  assert.equal(copilotParser.sniff({ text: COPILOT_SAMPLE, sourcePath: 'c.jsonl' }), 1)

  assert.equal(claudeCodeParser.sniff({ text: GEMINI_SAMPLE, sourcePath: 'b.jsonl' }), 0)
  assert.equal(geminiParser.sniff({ text: COPILOT_SAMPLE, sourcePath: 'c.jsonl' }), 0)
  assert.equal(copilotParser.sniff({ text: CLAUDE_SAMPLE, sourcePath: 'a.jsonl' }), 0)

  assert.equal(sniffParser(CLAUDE_SAMPLE, 'a.jsonl')?.parser.id, 'claude-code')
  assert.equal(sniffParser(GEMINI_SAMPLE, 'b.jsonl')?.parser.id, 'gemini')
  assert.equal(sniffParser(COPILOT_SAMPLE, 'c.jsonl')?.parser.id, 'copilot')
})

test('非 jsonl 不认', () => {
  assert.equal(claudeCodeParser.sniff({ text: CLAUDE_SAMPLE, sourcePath: 'a.txt' }), 0)
  assert.equal(geminiParser.sniff({ text: GEMINI_SAMPLE, sourcePath: 'b.txt' }), 0)
  assert.equal(copilotParser.sniff({ text: COPILOT_SAMPLE, sourcePath: 'c.txt' }), 0)
})

test('Claude Code 归一化出统一事件', () => {
  const session = claudeCodeParser.parse({
    text: CLAUDE_SAMPLE,
    sourcePath: 'a.jsonl',
    agentId: 'claude-code'
  })
  assert.ok(session)
  assert.equal(session!.agentId, 'claude-code')
  assert.equal(session!.sourceId, 'cc-1')
  assert.equal(session!.cwd, 'D:/work/demo')
  assert.equal(session!.title, '装依赖')
  // 模型名尾部的上下文标记要去掉
  assert.equal(session!.model, 'claude-sonnet-4')
  assert.equal(session!.cost, 0.42)
  // 输入 token 含缓存命中与缓存写入
  assert.equal(session!.inputTokens, 160)
  assert.equal(session!.outputTokens, 20)

  const types = session!.events.map((event) => event.type)
  assert.ok(types.includes('message'))
  assert.ok(types.includes('reasoning'))
  assert.ok(types.includes('tool_call'))
  assert.ok(types.includes('tool_result'))

  // 系统提示 / 旁支子代理 / 合成提示都不进时间线
  const texts = session!.events.map((event) => event.text).join('\n')
  assert.ok(!texts.includes('系统提示'))
  assert.ok(!texts.includes('子代理的旁支消息'))
  assert.ok(!texts.includes('框架合成的提示'))

  const seqs = session!.events.map((event) => event.seq)
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1))
})

test('Claude Code 工具调用与结果对得上工具名', () => {
  const session = claudeCodeParser.parse({
    text: CLAUDE_SAMPLE,
    sourcePath: 'a.jsonl',
    agentId: 'claude-code'
  })
  assert.ok(session)
  const call = session!.events.find((event) => event.type === 'tool_call')
  assert.ok(call)
  assert.equal(call!.toolName, 'Bash')
  assert.deepEqual(call!.payloadRaw, { command: 'npm i left-pad' })

  const result = session!.events.find((event) => event.type === 'tool_result')
  assert.ok(result)
  assert.equal(result!.toolName, 'Bash')
  assert.equal(result!.text, 'added 1 package')
})

test('Gemini 归一化出统一事件并还原工作区', () => {
  const session = geminiParser.parse({
    text: GEMINI_SAMPLE,
    sourcePath: 'b.jsonl',
    agentId: 'gemini'
  })
  assert.ok(session)
  assert.equal(session!.sourceId, 'gm-1')
  assert.equal(session!.cwd, 'D:\\work\\demo')
  assert.equal(session!.title, '当前是什么模型')
  assert.equal(session!.model, 'gemini-3-pro')
  assert.equal(session!.inputTokens, 13169)
  assert.equal(session!.outputTokens, 30)

  // 用户提问 → 思考 → 回答
  const types = session!.events.map((event) => event.type)
  assert.deepEqual(types, ['message', 'reasoning', 'message'])
  // 注入的上下文块不进时间线
  assert.ok(!session!.events.some((event) => event.text.includes('session_context')))
  // 思考碎片按词补空格
  assert.equal(session!.events[1]!.text, 'The user is asking')
})

test('Copilot 归一化出统一事件', () => {
  const session = copilotParser.parse({
    text: COPILOT_SAMPLE,
    sourcePath: 'c.jsonl',
    agentId: 'copilot'
  })
  assert.ok(session)
  assert.equal(session!.sourceId, 'cp-1')
  assert.equal(session!.cwd, 'D:/work/demo')
  assert.equal(session!.title, '你好')
  // auto 是路由模式，实际模型来自 auto_mode_resolved
  assert.equal(session!.model, 'mai-code-2-flash')
  assert.equal(session!.inputTokens, 19858)
  assert.equal(session!.outputTokens, 11)

  const texts = session!.events.map((event) => event.text).join('\n')
  assert.ok(!texts.includes('GitHub Copilot CLI.'))

  const call = session!.events.find((event) => event.type === 'tool_call')
  assert.ok(call)
  assert.equal(call!.toolName, 'powershell')
  assert.deepEqual(call!.payloadRaw, { command: 'Get-ChildItem' })

  const seqs = session!.events.map((event) => event.seq)
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1))
})
