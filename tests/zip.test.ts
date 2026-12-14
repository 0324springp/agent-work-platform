import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { crc32, createZip } from '../apps/desktop/src/main/zip'

test('CRC-32 与标准校验值一致', () => {
  assert.equal(crc32(Buffer.from('123456789', 'utf8')), 0xcbf43926)
  assert.equal(crc32(Buffer.from('', 'utf8')), 0)
})

test('生成的 zip 结构正确且能还原出原始内容', () => {
  const entries = [
    { name: 'manifest.json', data: Buffer.from('{"a":1}', 'utf8') },
    { name: 'logs/audit-2026-12-14.log', data: Buffer.from('x'.repeat(5000), 'utf8') }
  ]
  const zip = createZip(entries, new Date('2026-12-14T08:00:00.000Z'))

  // 局部文件头
  assert.equal(zip.readUInt32LE(0), 0x04034b50)
  const method = zip.readUInt16LE(8)
  const crc = zip.readUInt32LE(14)
  const compSize = zip.readUInt32LE(18)
  const uncompSize = zip.readUInt32LE(22)
  const nameLen = zip.readUInt16LE(26)
  const extraLen = zip.readUInt16LE(28)
  const name = zip.subarray(30, 30 + nameLen).toString('utf8')
  assert.equal(name, 'manifest.json')
  assert.equal(crc, crc32(entries[0].data))
  assert.equal(uncompSize, entries[0].data.length)

  const payload = zip.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize)
  const restored = method === 8 ? inflateRawSync(payload) : payload
  assert.equal(restored.toString('utf8'), '{"a":1}')

  // 中央目录 + 结束记录
  const eocdOffset = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(eocdOffset > 0, '缺少 zip 结束记录')
  assert.equal(zip.readUInt16LE(eocdOffset + 10), entries.length)
  assert.equal(zip.readUInt32LE(eocdOffset + 16) > 0, true)
})
