import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PARSE_LIMITS, resolveLimits } from '../packages/parsers/src/limits'
import { getParser, parseFile } from '../packages/parsers/src/index'

const AGENT = 'claude-code'

function parser(): NonNullable<ReturnType<typeof getParser>> {
  const found = getParser(AGENT)
  assert.ok(found)
  return found
}

test('默认上限就是约定的值（改上限要连基线一起改）', () => {
  assert.equal(DEFAULT_PARSE_LIMITS.maxFileBytes, 32 * 1024 * 1024)
  assert.equal(DEFAULT_PARSE_LIMITS.maxLineChars, 1024 * 1024)
  assert.equal(DEFAULT_PARSE_LIMITS.maxLines, 200_000)
  assert.equal(DEFAULT_PARSE_LIMITS.maxEvents, 50_000)
  assert.equal(DEFAULT_PARSE_LIMITS.timeBudgetMs, 5_000)
})

test('上限覆盖：非法值回落到默认值，不接受负数与 NaN', () => {
  const limits = resolveLimits({ maxFileBytes: -1, maxLineChars: Number.NaN, maxEvents: 10 })
  assert.equal(limits.maxFileBytes, DEFAULT_PARSE_LIMITS.maxFileBytes)
  assert.equal(limits.maxLineChars, DEFAULT_PARSE_LIMITS.maxLineChars)
  assert.equal(limits.maxEvents, 10)
})

test('超大文件：在解码前就被挡下（体积上限是硬护栏）', () => {
  const outcome = parseFile(
    parser(),
    { text: 'x'.repeat(5000), sourcePath: 'D:/agent/huge.jsonl', agentId: AGENT },
    { limits: { maxFileBytes: 1024 } }
  )
  assert.equal(outcome.ok, false)
  assert.equal(outcome.failure?.kind, 'too-large')
  assert.equal(outcome.session, null)
})

test('超长行：被截断处理，该行解析不了就跳过，其余行照常', () => {
  const long = 'y'.repeat(5000)
  const text = [
    '{"type":"user","timestamp":"2026-12-04T12:00:00.000Z","sessionId":"s1","message":{"role":"user","content":"短的一行"}}',
    '{"type":"user","timestamp":"2026-12-04T12:00:01.000Z","message":{"role":"user","content":"' + long + '"}}',
    '{"type":"user","timestamp":"2026-12-04T12:00:02.000Z","sessionId":"s1","message":{"role":"user","content":"截断之后的一行"}}'
  ].join('\n')
  const outcome = parseFile(
    parser(),
    { text, sourcePath: 'D:/agent/long.jsonl', agentId: AGENT },
    { limits: { maxLineChars: 1000 } }
  )
  assert.equal(outcome.ok, true)
  assert.ok(outcome.issues.some((issue) => issue.kind === 'truncated-line'))
  const texts = outcome.session?.events.map((event) => event.text) ?? []
  assert.ok(texts.some((text) => text.includes('短的一行')))
  assert.ok(texts.some((text) => text.includes('截断之后的一行')))
})

test('行数超限：尾部行被丢弃，并留下 issue', () => {
  const lines: string[] = []
  for (let i = 0; i < 100; i += 1) {
    lines.push(
      '{"type":"user","timestamp":"2026-12-04T12:00:00.000Z","sessionId":"s1","message":{"role":"user","content":"第 ' +
        i +
        ' 条"}}'
    )
  }
  const outcome = parseFile(
    parser(),
    { text: lines.join('\n'), sourcePath: 'D:/agent/lines.jsonl', agentId: AGENT },
    { limits: { maxLines: 10 } }
  )
  assert.equal(outcome.ok, true)
  assert.ok(outcome.issues.some((issue) => issue.kind === 'too-many-lines'))
  assert.ok((outcome.session?.events.length ?? 0) <= 10)
})

test('事件数超限：内存占用有界（每条事件的上限）', () => {
  const lines: string[] = []
  for (let i = 0; i < 2000; i += 1) {
    lines.push(
      '{"type":"user","timestamp":"2026-12-04T12:00:00.000Z","sessionId":"s1","message":{"role":"user","content":"第 ' +
        i +
        ' 条"}}'
    )
  }
  const outcome = parseFile(
    parser(),
    { text: lines.join('\n'), sourcePath: 'D:/agent/events.jsonl', agentId: AGENT },
    { limits: { maxEvents: 100 } }
  )
  assert.equal(outcome.session?.events.length, 100)
  assert.ok(outcome.issues.some((issue) => issue.kind === 'event-cap'))
})

test('压力：8 MiB 文本 + 4 MiB 单行不会卡死或 OOM', () => {
  const filler = 'z'.repeat(1024)
  const lines: string[] = []
  for (let i = 0; i < 8192; i += 1) {
    lines.push(
      '{"type":"user","timestamp":"2026-12-04T12:00:00.000Z","sessionId":"s1","message":{"role":"user","content":"' +
        filler +
        '"}}'
    )
  }
  lines.push('{"type":"user","message":{"role":"user","content":"' + 'q'.repeat(4 * 1024 * 1024) + '"}}')
  const text = lines.join('\n')

  const rssBefore = process.memoryUsage().rss
  const started = Date.now()
  const outcome = parseFile(parser(), {
    text,
    sourcePath: 'D:/agent/stress.jsonl',
    agentId: AGENT
  })
  const elapsed = Date.now() - started
  const rssAfter = process.memoryUsage().rss

  assert.equal(outcome.ok, true)
  assert.ok(elapsed < 15_000, '解析耗时 ' + elapsed + ' ms，超出预期')
  assert.ok(rssAfter - rssBefore < 1024 * 1024 * 1024, '常驻内存增长过大')
  assert.ok((outcome.session?.events.length ?? 0) <= DEFAULT_PARSE_LIMITS.maxEvents)
  console.log(
    '压力样本：' +
      (text.length / 1024 / 1024).toFixed(1) +
      ' MiB，解析耗时 ' +
      elapsed +
      ' ms，事件 ' +
      outcome.session?.events.length +
      ' 条'
  )
})
