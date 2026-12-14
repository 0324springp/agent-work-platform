import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuditRecord } from '../packages/core/src/gate'
import {
  AUDIT_FILE_PREFIX,
  auditStatsIn,
  listAuditFiles,
  pruneAuditFiles,
  readAuditRecordsFrom,
  writeAuditRecordTo
} from '../apps/desktop/src/main/audit-store'

function makeRecord(ts: string, filler = ''): AuditRecord {
  return {
    ts,
    channel: 'git:commit',
    capability: 'destructive',
    baseCapability: 'destructive',
    action: 'allow',
    mode: 'observe',
    reasons: ['capability-destructive'],
    messages: ['测试记录' + filler],
    paths: [{
      argument: 'path',
      raw: 'a.ts',
      resolved: 'C:\\work\\a.ts',
      scope: 'repo-relative',
      access: 'read',
      inside: true,
      root: 'C:\\work'
    }],
    outsideRoots: false,
    confirmed: false,
    switches: { audit: true, enforce: false, requireConfirmation: false }
  }
}

test('写入的审计记录能原样读回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-audit-'))
  assert.equal(writeAuditRecordTo(dir, makeRecord('2026-12-14T01:00:00.000Z')), true)
  const records = readAuditRecordsFrom(dir)
  assert.equal(records.length, 1)
  assert.equal(records[0].channel, 'git:commit')
  assert.equal(records[0].capability, 'destructive')
  assert.equal(records[0].paths[0].inside, true)
  assert.equal(records[0].switches.enforce, false)
})

test('单文件超上限时轮转，且轮转文件数有硬上限', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-audit-'))
  const filler = 'x'.repeat(300)
  // 上限按「两条记录的字节数」算，保证每个文件恰好装 2 条
  const recordBytes = Buffer.byteLength(JSON.stringify(makeRecord('2026-12-14T01:00:00.000Z', filler))) + 1
  const cap = recordBytes * 2
  for (let index = 0; index < 20; index += 1) {
    writeAuditRecordTo(dir, makeRecord('2026-12-14T01:00:00.000Z', filler), {
      maxFileBytes: cap,
      maxFilesPerDay: 2
    })
  }
  const files = listAuditFiles(dir)
  // 当前文件 + 最多 2 个轮转文件
  assert.equal(files.length, 3, '轮转文件数不对：' + files.length)
  assert.ok(existsSync(join(dir, AUDIT_FILE_PREFIX + '2026-12-14.log')))
  assert.ok(existsSync(join(dir, AUDIT_FILE_PREFIX + '2026-12-14.log.1')))
  assert.ok(existsSync(join(dir, AUDIT_FILE_PREFIX + '2026-12-14.log.2')))

  // 总量有硬上限：旧的记录会被丢弃，只留下最近 6 条（3 个文件 × 2 条）
  const records = readAuditRecordsFrom(dir, 1000)
  assert.equal(records.length, 6, '保留的记录数不对：' + records.length)
  // 最新的记录不能被轮转丢掉
  assert.equal(records[records.length - 1].ts, '2026-12-14T01:00:00.000Z')
  // 每个文件都不超过单文件上限
  for (const file of files) {
    assert.ok(statSync(file).size <= cap, '单文件超限：' + file)
  }
})

test('超过保留期的日志会被清理（含轮转文件）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-audit-'))
  const old = AUDIT_FILE_PREFIX + '2020-01-01.log'
  writeFileSync(join(dir, old), '{"ts":"2020-01-01T00:00:00.000Z"}\n')
  writeFileSync(join(dir, old + '.1'), '{"ts":"2020-01-01T00:00:00.000Z"}\n')
  writeFileSync(join(dir, AUDIT_FILE_PREFIX + '2026-12-14.log'), '{"ts":"2026-12-14T00:00:00.000Z"}\n')

  pruneAuditFiles(dir, new Date('2026-12-14T12:00:00.000Z'), 14)
  assert.equal(existsSync(join(dir, old)), false)
  assert.equal(existsSync(join(dir, old + '.1')), false)
  assert.equal(existsSync(join(dir, AUDIT_FILE_PREFIX + '2026-12-14.log')), true)
})

test('审计概览统计文件数、条数与字节数', () => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-audit-'))
  writeAuditRecordTo(dir, makeRecord('2026-12-14T01:00:00.000Z'))
  writeAuditRecordTo(dir, makeRecord('2026-12-15T01:00:00.000Z'))
  const stats = auditStatsIn(dir)
  assert.equal(stats.files, 2)
  assert.equal(stats.records, 2)
  assert.ok(stats.bytes > 0)
  assert.equal(stats.oldestDay, '2026-12-14')
  assert.equal(stats.newestDay, '2026-12-15')
  assert.equal(readdirSync(dir).filter((name) => name.startsWith('audit-')).length, 2)
})
