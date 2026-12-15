import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getParser, parseFile } from '../packages/parsers/src/index'

/** 造一个只在 parse 里抛异常的 parser：模拟上游格式变化导致的解析器内部错误 */
const explodingParser = {
  id: 'exploding',
  agentId: 'exploding',
  sniff: () => 0,
  parse: () => {
    throw new Error('模拟解析器内部异常')
  }
}

test('空文件：结构化跳过，不抛异常', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const outcome = parseFile(parser, {
    text: '   \n\n  ',
    sourcePath: 'D:/agent/.claude/projects/demo/empty.jsonl',
    agentId: 'claude-code'
  })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.failure?.kind, 'empty')
  assert.equal(outcome.failure?.agentId, 'claude-code')
  assert.equal(outcome.failure?.parserId, 'claude-code')
  assert.equal(outcome.failure?.fileName, 'empty.jsonl')
  assert.equal(outcome.session, null)
})

test('超过体积上限：直接跳过，不解码不解析', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const outcome = parseFile(
    parser,
    { text: 'x'.repeat(1000), sourcePath: 'D:/agent/big.jsonl', agentId: 'claude-code' },
    { limits: { maxFileBytes: 100 } }
  )
  assert.equal(outcome.ok, false)
  assert.equal(outcome.failure?.kind, 'too-large')
  assert.match(String(outcome.failure?.message), /超过上限/)
})

test('解析器抛异常：被边界接住，变成文件级失败', () => {
  const outcome = parseFile(explodingParser, {
    text: '{}',
    sourcePath: 'D:/agent/broken.jsonl',
    agentId: 'exploding'
  })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.failure?.kind, 'crash')
  assert.match(String(outcome.failure?.message), /模拟解析器内部异常/)
  assert.equal(outcome.failure?.agentId, 'exploding')
  assert.equal(outcome.failure?.fileName, 'broken.jsonl')
})

test('时间预算耗尽：丢弃结果并标成 timeout', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const outcome = parseFile(
    parser,
    { text: '{"type":"user"}', sourcePath: 'D:/agent/slow.jsonl', agentId: 'claude-code' },
    { limits: { timeBudgetMs: 0 } }
  )
  assert.equal(outcome.ok, false)
  assert.equal(outcome.failure?.kind, 'timeout')
})

test('坏行被定位到具体行号，其余行照常解析', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const text = [
    '{"type":"user","timestamp":"2026-12-04T08:00:00.000Z","sessionId":"s1","message":{"role":"user","content":"好的那一行"}}',
    '{"type":"user","message":{"role":"user","content":"坏掉的一行',
    '{"type":"assistant","timestamp":"2026-12-04T08:00:02.000Z","sessionId":"s1","message":{"role":"assistant","content":[{"type":"text","text":"还是好的"}]}}'
  ].join('\n')
  const outcome = parseFile(parser, { text, sourcePath: 'D:/agent/x.jsonl', agentId: 'claude-code' })
  assert.equal(outcome.ok, true)
  assert.ok(outcome.session)
  assert.equal(outcome.session?.events.length, 2)
  const malformed = outcome.issues.find((issue) => issue.kind === 'malformed-line')
  assert.ok(malformed)
  assert.equal(malformed?.line, 2)
})

test('文件级失败不会连累下一次解析（同一个 parser 继续可用）', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const bad = parseFile(parser, {
    text: 'not json at all',
    sourcePath: 'D:/agent/bad.jsonl',
    agentId: 'claude-code'
  })
  assert.equal(bad.ok, false)

  const good = parseFile(parser, {
    text: '{"type":"user","timestamp":"2026-12-04T09:00:00.000Z","sessionId":"s2","message":{"role":"user","content":"我没事"}}',
    sourcePath: 'D:/agent/good.jsonl',
    agentId: 'claude-code'
  })
  assert.equal(good.ok, true)
  assert.equal(good.session?.events.length, 1)
})

test('事件数上限：超限后停止产出事件并留下 issue', () => {
  const parser = getParser('claude-code')
  assert.ok(parser)
  const lines: string[] = []
  for (let i = 0; i < 50; i += 1) {
    lines.push(
      '{"type":"user","timestamp":"2026-12-04T10:00:00.000Z","sessionId":"s3","message":{"role":"user","content":"第 ' +
        i +
        ' 条"}}'
    )
  }
  const outcome = parseFile(
    parser,
    { text: lines.join('\n'), sourcePath: 'D:/agent/many.jsonl', agentId: 'claude-code' },
    { limits: { maxEvents: 10 } }
  )
  assert.equal(outcome.ok, true)
  assert.equal(outcome.session?.events.length, 10)
  assert.ok(outcome.issues.some((issue) => issue.kind === 'event-cap'))
})
