import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getParser, parseFile } from '../packages/parsers/src/index'
import { decodeUtf8 } from '../packages/parsers/src/safe'
import {
  ROWS_AGENTS,
  TEXT_AGENTS,
  listAgentFixtures,
  listEdgeFixtures,
  parseFixture,
  type Fixture
} from './parser-fixtures'

/**
 * 畸形输入矩阵：所有 Agent × {正常, 畸形}，再加一组跨 Agent 的极端输入。
 *
 * 判定口径只有一条：**绝不抛未捕获异常**。
 * 解析器要么解析出内容，要么以结构化失败被跳过；两种都不许把整批样本带崩。
 */

const agentFixtures = listAgentFixtures()
const edgeFixtures = listEdgeFixtures()

test('每个 Agent 都有正常样本与畸形样本', () => {
  const ids = agentFixtures.map((fixture) => fixture.id)
  assert.equal(ids.length, 28)
  for (const agentId of TEXT_AGENTS) {
    assert.ok(ids.includes(agentId + '/normal.jsonl'), agentId + ' 缺正常样本')
    assert.ok(ids.includes(agentId + '/malformed.jsonl'), agentId + ' 缺畸形样本')
  }
  for (const agentId of ROWS_AGENTS) {
    assert.ok(ids.includes(agentId + '/normal.json'), agentId + ' 缺正常样本')
    assert.ok(ids.includes(agentId + '/malformed.json'), agentId + ' 缺畸形样本')
  }
})

test('畸形输入矩阵：全部样本都不抛异常，且失败都有结构化原因', () => {
  const rows: string[] = []
  for (const fixture of agentFixtures) {
    let outcome
    try {
      outcome = parseFixture(fixture)
    } catch (error) {
      assert.fail(fixture.id + ' 抛出了未捕获异常：' + String(error))
    }
    if (outcome.ok) {
      assert.ok(outcome.session, fixture.id + ' 声称成功但没有会话')
      rows.push(fixture.id + ' → 解析出 ' + outcome.session?.events.length + ' 条事件')
    } else {
      assert.ok(outcome.failure, fixture.id + ' 失败但没有失败原因')
      assert.ok(outcome.failure?.kind, fixture.id + ' 失败原因缺类别')
      assert.equal(outcome.failure?.agentId, fixture.agentId)
      assert.ok(outcome.failure?.fileName, fixture.id + ' 失败原因缺文件名')
      rows.push(fixture.id + ' → 跳过（' + outcome.failure?.kind + '）')
    }
  }
  console.log('\n畸形输入 → 各 Agent 的实际表现：\n  ' + rows.join('\n  '))
})

test('畸形样本：坏行被跳过，好行照样解析（坏行不吞掉整份会话）', () => {
  const claude = agentFixtures.find((f) => f.id === 'claude-code/malformed.jsonl')
  assert.ok(claude)
  const outcome = parseFixture(claude)
  assert.equal(outcome.ok, true)
  assert.ok(outcome.session)
  // 第一行是正常用户消息，最后一行是正常助手消息，中间的坏行被跳过
  const texts = outcome.session?.events.map((event) => event.text) ?? []
  assert.ok(texts.some((text) => text.includes('第一条是正常的')))
  assert.ok(texts.some((text) => text.includes('深层嵌套')))
  assert.ok(!texts.some((text) => text.includes('半截的内容')))
})

test('跨 Agent 的极端输入：每个文本 parser 都必须扛住', () => {
  for (const edge of edgeFixtures) {
    for (const agentId of TEXT_AGENTS) {
      const parser = getParser(agentId)
      assert.ok(parser)
      let outcome
      try {
        outcome = parseFile(parser, {
          text: edge.text,
          sourcePath: edge.id,
          agentId
        })
      } catch (error) {
        assert.fail(agentId + ' 处理 ' + edge.id + ' 时抛出未捕获异常：' + String(error))
      }
      if (!outcome.ok) {
        assert.ok(outcome.failure?.kind, agentId + ' / ' + edge.id + ' 失败原因缺类别')
        assert.equal(outcome.failure?.agentId, agentId)
      }
    }
  }
})

test('非 UTF-8 字节：被替换成 U+FFFD 并记录，不抛异常', () => {
  const edge = edgeFixtures.find((f) => f.id === '_edge/invalid-utf8.jsonl')
  assert.ok(edge)
  const parser = getParser('claude-code')
  assert.ok(parser)
  const bytes = Buffer.from(edge.text, 'utf8')
  assert.ok(bytes.length > 0)
  // 直接用字节走一遍（decodeUtf8 路径）：非法字节被替换，不抛异常
  const decoded = decodeUtf8(new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]))
  assert.ok(decoded.invalidBytes > 0)
  assert.ok(decoded.text.includes('\ufffd'))
})
