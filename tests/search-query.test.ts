import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { MIN_TRIGRAM_TOKEN, planSearchQuery } from '../apps/desktop/src/main/db/search-query'

function ftsDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec("CREATE VIRTUAL TABLE f USING fts5(x, tokenize='trigram')")
  db.prepare('INSERT INTO f VALUES (?)').run('hello world')
  db.prepare('INSERT INTO f VALUES (?)').run('world hello')
  db.prepare('INSERT INTO f VALUES (?)').run('unrelated content')
  return db
}

function matchCount(db: DatabaseSync, match: string): number {
  return (db.prepare('SELECT count(*) AS c FROM f WHERE f MATCH ?').get(match) as { c: number }).c
}

test('trigram 索引不了 3 字符以下的词', () => {
  const db = ftsDb()
  // 老写法把整条查询当成一个短语，短词会让命中直接归零
  assert.equal(matchCount(db, '"hello ab"'), 0)
  assert.equal(matchCount(db, '"hello"'), 2)
  assert.equal(MIN_TRIGRAM_TOKEN, 3)
})

test('短词被剔除，不会拖垮整条查询', () => {
  const plan = planSearchQuery('hello ab')
  assert.equal(plan.match, '"hello"')
  assert.deepEqual(plan.tokens, ['hello'])
  assert.deepEqual(plan.dropped, ['ab'])
  assert.equal(matchCount(ftsDb(), plan.match as string), 2)
})

test('全部词都过短时退回 LIKE', () => {
  const plan = planSearchQuery('ab cd')
  assert.equal(plan.match, null)
  assert.deepEqual(plan.tokens, [])
  assert.deepEqual(plan.dropped, ['ab', 'cd'])
})

test('单个 2 字符查询也退回 LIKE', () => {
  assert.equal(planSearchQuery('ab').match, null)
  assert.equal(planSearchQuery('a').match, null)
  assert.equal(planSearchQuery('   ').match, null)
})

test('多个词用 AND 连接', () => {
  const plan = planSearchQuery('hello world')
  assert.equal(plan.match, '"hello" AND "world"')
  // 顺序不影响命中（AND 而非短语）
  assert.equal(matchCount(ftsDb(), plan.match as string), 2)
})

test('双引号是 FTS5 语法字符，先剔除', () => {
  assert.equal(planSearchQuery('"hello"').match, '"hello"')
  assert.equal(planSearchQuery('say "hello" now').match, '"say" AND "hello" AND "now"')
})

test('中文按字符数参与索引', () => {
  const plan = planSearchQuery('你好世界')
  assert.equal(plan.match, '"你好世界"')
  assert.equal(planSearchQuery('你好').match, null)
})
