import { test } from 'node:test'
import assert from 'node:assert/strict'
import { piParser } from '../packages/parsers/src/pi'
import { sniffParser } from '../packages/parsers/src/index'
import {
  cleanText,
  countMessages,
  makeTitle,
  oneLine,
  resequence,
  toTimestamp
} from '../packages/parsers/src/types'

const PI_SAMPLE = [
  JSON.stringify({
    type: 'session',
    id: 'sess-1',
    timestamp: '2026-12-01T10:00:00.000Z',
    cwd: 'C:/work/demo'
  }),
  JSON.stringify({
    type: 'message',
    timestamp: '2026-12-01T10:00:01.000Z',
    message: { role: 'user', content: [{ type: 'text', text: '帮我看看这个文件' }] }
  }),
  JSON.stringify({
    type: 'message',
    timestamp: '2026-12-01T10:00:02.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '先读文件' },
        { type: 'text', text: '好的' },
        { type: 'toolCall', name: 'read_file', arguments: { path: 'a.ts' } }
      ],
      model: 'demo-model',
      usage: { input: 100, output: 20, cost: { total: 0.02 } }
    }
  }),
  JSON.stringify({
    type: 'message',
    timestamp: '2026-12-01T10:00:03.000Z',
    message: { role: 'system', content: [{ type: 'text', text: '系统提示，不该进归档' }] }
  })
].join('\n')

test('嗅探器认出 pi 格式', () => {
  assert.equal(piParser.sniff({ text: PI_SAMPLE, sourcePath: 'x.jsonl' }), 1)
  const sniffed = sniffParser(PI_SAMPLE, 'x.jsonl')
  assert.ok(sniffed)
  assert.equal(sniffed.parser.id, 'pi')
  assert.ok(sniffed.confidence > 0)
})

test('非 jsonl 不认', () => {
  assert.equal(piParser.sniff({ text: PI_SAMPLE, sourcePath: 'x.txt' }), 0)
})

test('pi 归一化出统一事件', () => {
  const session = piParser.parse({
    text: PI_SAMPLE,
    sourcePath: 'x.jsonl',
    agentId: 'pi'
  })
  assert.ok(session)
  assert.equal(session!.agentId, 'pi')
  assert.equal(session!.cwd, 'C:/work/demo')
  assert.equal(session!.model, 'demo-model')
  assert.equal(session!.title, '帮我看看这个文件')

  const types = session!.events.map((event) => event.type)
  assert.ok(types.includes('message'))
  assert.ok(types.includes('reasoning'))
  assert.ok(types.includes('tool_call'))
  // system 消息被过滤
  assert.ok(!session!.events.some((event) => event.text.includes('系统提示')))
})

test('事件序号连续，工具调用保留原始参数', () => {
  const session = piParser.parse({ text: PI_SAMPLE, sourcePath: 'x.jsonl', agentId: 'pi' })
  assert.ok(session)
  const seqs = session!.events.map((event) => event.seq)
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1))

  const toolCall = session!.events.find((event) => event.type === 'tool_call')
  assert.ok(toolCall)
  assert.equal(toolCall!.toolName, 'read_file')
  assert.deepEqual(toolCall!.payloadRaw, { path: 'a.ts' })
})

test('token 与成本累加', () => {
  const session = piParser.parse({ text: PI_SAMPLE, sourcePath: 'x.jsonl', agentId: 'pi' })
  assert.ok(session)
  assert.equal(session!.inputTokens, 100)
  assert.equal(session!.outputTokens, 20)
  assert.equal(session!.cost, 0.02)
})

test('共享工具函数', () => {
  assert.equal(cleanText('\u001b[31mred\u001b[0m'), 'red')
  assert.equal(cleanText(null), '')
  assert.ok(cleanText('x'.repeat(40000)).endsWith('（已截断）'))
  assert.equal(oneLine('a\n  b   c'), 'a b c')
  assert.equal(toTimestamp(1764573600), 1764573600000)
  assert.equal(toTimestamp(1764573600000), 1764573600000)
  assert.equal(toTimestamp('2026-12-01T10:00:00.000Z'), Date.parse('2026-12-01T10:00:00.000Z'))
  assert.equal(toTimestamp('not a date'), null)
  assert.equal(makeTitle([null, '  ', '标题'], 'fallback'), '标题')
  assert.equal(makeTitle([], 'fallback'), 'fallback')
  assert.equal(countMessages([{ type: 'message' }, { type: 'reasoning' }, { type: 'tool_call' }] as never), 2)

  const events = [{ seq: 0 }, { seq: 0 }, { seq: 0 }] as never[]
  resequence(events)
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3])
})
