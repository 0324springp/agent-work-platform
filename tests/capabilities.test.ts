import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPC } from '../packages/core/src/ipc'
import {
  CAPABILITY_DEFINITIONS,
  CAPABILITY_REGISTRY,
  capabilityDistribution,
  capabilityLevelOf,
  capabilityOf,
  isRegisteredChannel,
  listChannelDefinitions
} from '../packages/core/src/capabilities'

const MAIN_DIR = fileURLToPath(new URL('../apps/desktop/src/main/', import.meta.url))

function collectTsFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...collectTsFiles(full))
    else if (full.endsWith('.ts')) files.push(full)
  }
  return files
}

/** 主进程侧真正引用到的通道（注册 / 发送都算引用） */
const referencedInMain = new Set<string>()
for (const file of collectTsFiles(MAIN_DIR)) {
  const source = readFileSync(file, 'utf8')
  const pattern = /IPC\.([A-Za-z0-9_]+)/g
  let match = pattern.exec(source)
  while (match) {
    const key = match[1] as keyof typeof IPC
    const channel = IPC[key]
    if (channel) referencedInMain.add(channel)
    match = pattern.exec(source)
  }
}

test('每条 IPC 常量都登记了能力等级（新增通道漏登记会在这里失败）', () => {
  const channels = Object.values(IPC)
  // 79 条基线 + 5 条 security 通道 + P2-6 的 2 条归档开关通道 + 应用内浮层 1 条 + 32 条 native-agent 通道
  assert.equal(channels.length, 119)
  for (const channel of channels) {
    const definition = capabilityOf(channel)
    assert.ok(definition, '通道没有登记能力等级：' + channel)
    assert.ok(
      definition.capability === 'read' ||
        definition.capability === 'write' ||
        definition.capability === 'destructive',
      '能力等级非法：' + channel
    )
    assert.ok(definition.reason.length > 0, '通道缺少判定理由：' + channel)
  }
})

test('登记表里不允许出现 IPC 常量表之外的通道', () => {
  const known = new Set(Object.values(IPC))
  for (const definition of CAPABILITY_DEFINITIONS) {
    assert.ok(known.has(definition.channel), '登记表里有未知通道：' + definition.channel)
  }
  assert.equal(CAPABILITY_REGISTRY.size, CAPABILITY_DEFINITIONS.length)
})

test('登记表里的 registered 标记与主进程实际引用一致', () => {
  for (const definition of CAPABILITY_DEFINITIONS) {
    assert.equal(
      definition.registered,
      referencedInMain.has(definition.channel),
      '注册状态与主进程不一致：' + definition.channel
    )
  }
})

test('已知死通道 archive:import-for-session 有登记但主进程未引用', () => {
  assert.equal(isRegisteredChannel(IPC.archiveImportForSession), false)
  assert.equal(capabilityLevelOf(IPC.archiveImportForSession), 'destructive')
  assert.equal(referencedInMain.has(IPC.archiveImportForSession), false)
})

test('计划里首批要上闸门的 8 条通道都在 destructive 档', () => {
  const firstBatch = [
    IPC.gitCommit,
    IPC.gitRevertFile,
    IPC.changesRevertFile,
    IPC.changesRevertHunk,
    IPC.changesAcceptFile,
    IPC.changesAcceptHunk,
    IPC.sessionsRemove,
    IPC.sessionsStop
  ]
  for (const channel of firstBatch) {
    assert.equal(capabilityLevelOf(channel), 'destructive', channel)
  }
})

test('本轮按产品决定调整的四条通道落在 write 档', () => {
  // 用户显式点击启动 / 清空，视为明确意图（本轮 P1 第二轮的决定）
  for (const channel of [
    IPC.sessionsStart,
    IPC.sessionsRestart,
    IPC.sessionsRelaunch,
    IPC.activityClear
  ]) {
    assert.equal(capabilityLevelOf(channel), 'write', channel)
  }
}),

test('按通道名查询能力等级：已登记返回等级，未登记返回 null', () => {
  assert.equal(capabilityLevelOf(IPC.gitCommit), 'destructive')
  assert.equal(capabilityLevelOf(IPC.sessionsList), 'read')
  assert.equal(capabilityLevelOf('not:a:channel'), null)
  assert.equal(capabilityOf('not:a:channel'), null)
  assert.ok(capabilityOf(IPC.gitCommit))
})

test('能力分布统计与登记表条数一致', () => {
  const distribution = capabilityDistribution()
  assert.equal(
    distribution.read + distribution.write + distribution.destructive,
    CAPABILITY_DEFINITIONS.length
  )
  assert.equal(
    listChannelDefinitions('destructive').length,
    distribution.destructive
  )
  assert.equal(
    listChannelDefinitions('read').length,
    distribution.read
  )
  assert.equal(
    listChannelDefinitions('write').length,
    distribution.write
  )
})
