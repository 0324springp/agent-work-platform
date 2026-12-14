import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IPC } from '../packages/core/src/ipc'
import {
  DEFAULT_GATE_SETTINGS,
  GATE_ENV_KEYS,
  applyEnvOverrides,
  decodeConfirmRequired,
  encodeConfirmRequired,
  evaluateGate,
  fingerprintArgs,
  parseGateSettings,
  resolveGateMode,
  stableStringify,
  toAuditRecord
} from '../packages/core/src/gate'

const OBSERVE = { audit: true, enforce: false, requireConfirmation: false }
const ENFORCE = { audit: true, enforce: true, requireConfirmation: false }
const CONFIRM = { audit: true, enforce: true, requireConfirmation: true }

test('默认开关：只记录不拦截', () => {
  assert.equal(DEFAULT_GATE_SETTINGS.audit, true)
  assert.equal(DEFAULT_GATE_SETTINGS.enforce, false)
  assert.equal(DEFAULT_GATE_SETTINGS.requireConfirmation, false)
  assert.deepEqual(parseGateSettings(null), DEFAULT_GATE_SETTINGS)
  assert.deepEqual(parseGateSettings(''), DEFAULT_GATE_SETTINGS)
  assert.deepEqual(parseGateSettings('{ 坏掉的 json'), DEFAULT_GATE_SETTINGS)
  assert.deepEqual(parseGateSettings({ enforce: true }), {
    audit: true,
    enforce: true,
    requireConfirmation: false
  })
})

test('档位由开关组合决定', () => {
  assert.equal(resolveGateMode(OBSERVE), 'observe')
  assert.equal(resolveGateMode(ENFORCE), 'enforce')
  assert.equal(resolveGateMode(CONFIRM), 'enforce+confirm')
  assert.equal(resolveGateMode({ ...OBSERVE, requireConfirmation: true }), 'confirm')
})

test('环境变量覆盖持久化设置', () => {
  assert.deepEqual(applyEnvOverrides(OBSERVE, {}), OBSERVE)
  assert.equal(applyEnvOverrides(OBSERVE, { [GATE_ENV_KEYS.enforce]: '1' }).enforce, true)
  assert.equal(applyEnvOverrides(ENFORCE, { [GATE_ENV_KEYS.enforce]: '0' }).enforce, false)
  assert.equal(
    applyEnvOverrides(OBSERVE, { [GATE_ENV_KEYS.requireConfirmation]: 'true' })
      .requireConfirmation,
    true
  )
  // 认不出来的值不改设置
  assert.deepEqual(applyEnvOverrides(OBSERVE, { [GATE_ENV_KEYS.enforce]: 'maybe' }), OBSERVE)
})

test('observe 模式：破坏性调用也放行（只记录）', () => {
  const decision = evaluateGate(IPC.gitCommit, { repoId: 'r1', message: 'm' }, {}, OBSERVE)
  assert.equal(decision.action, 'allow')
  assert.equal(decision.capability, 'destructive')
  assert.equal(decision.requiresConfirmation, true)
  assert.equal(decision.mode, 'observe')
})

test('enforce 模式：路径越界的调用被直接拒绝', () => {
  const decision = evaluateGate(
    IPC.gitDiff,
    { repoId: 'r1', path: '..\\..\\Windows\\System32\\config' },
    { repoRoot: 'C:\\work\\repo', flavor: 'win32' },
    ENFORCE
  )
  assert.equal(decision.action, 'block')
  assert.equal(decision.outsideRoots, true)
  assert.equal(decision.baseCapability, 'read')
  assert.equal(decision.capability, 'destructive')
  assert.ok(decision.reasons.some((reason) => reason.code === 'path-escape'))
})

test('enforce 模式：合法路径照常放行', () => {
  const decision = evaluateGate(
    IPC.gitDiff,
    { repoId: 'r1', path: 'src\\main.ts' },
    { repoRoot: 'C:\\work\\repo', flavor: 'win32' },
    ENFORCE
  )
  assert.equal(decision.action, 'allow')
  assert.equal(decision.outsideRoots, false)
  assert.equal(decision.paths[0].inside, true)
})

test('requireConfirmation 模式：破坏性调用要求确认', () => {
  const decision = evaluateGate(IPC.gitCommit, { repoId: 'r1', message: 'm' }, {}, CONFIRM)
  assert.equal(decision.action, 'require-confirmation')
  assert.equal(decision.mode, 'enforce+confirm')
})

test('未登记的通道在 enforce 模式下按 fail-closed 拒绝', () => {
  const decision = evaluateGate('not:a:channel', {}, {}, ENFORCE)
  assert.equal(decision.action, 'block')
  assert.equal(decision.known, false)
  assert.ok(decision.reasons.some((reason) => reason.code === 'unknown-channel'))
  // observe 模式下不拦截，但仍然按 destructive 记录
  const observed = evaluateGate('not:a:channel', {}, {}, OBSERVE)
  assert.equal(observed.action, 'allow')
  assert.equal(observed.capability, 'destructive')
})

test('参数指纹：同参数同指纹，换参数换指纹，键顺序不影响', () => {
  assert.equal(fingerprintArgs({ a: 1, b: 2 }), fingerprintArgs({ b: 2, a: 1 }))
  assert.notEqual(fingerprintArgs({ a: 1 }), fingerprintArgs({ a: 2 }))
  assert.equal(stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}')
})

test('确认挑战的编码与解码往返', () => {
  const payload = {
    challengeId: 'c-1',
    token: 't-1',
    channel: IPC.gitCommit,
    capability: 'destructive' as const,
    summary: 'git:commit → destructive（需二次确认）',
    paths: [{ argument: 'path', resolved: 'C:\\work\\a.ts', inside: true }]
  }
  const encoded = encodeConfirmRequired(payload)
  const decoded = decodeConfirmRequired(encoded)
  assert.ok(decoded)
  assert.equal(decoded.challengeId, 'c-1')
  assert.equal(decoded.token, 't-1')
  assert.equal(decoded.channel, IPC.gitCommit)
  assert.equal(decoded.paths[0].inside, true)

  // Electron 会在消息前面加前缀，解码要能处理
  const prefixed =
    "Error invoking remote method 'git:commit': Error: " + encoded
  assert.equal(decodeConfirmRequired(prefixed)?.challengeId, 'c-1')
  // 普通错误不是确认挑战
  assert.equal(decodeConfirmRequired('路径越界'), null)
  assert.equal(decodeConfirmRequired(new Error('boom')), null)
})

test('审计记录包含时间、通道、等级、原因码、路径与开关状态', () => {
  const decision = evaluateGate(
    IPC.gitDiff,
    { repoId: 'r1', path: '..\\..\\evil' },
    { repoRoot: 'C:\\work\\repo', flavor: 'win32' },
    OBSERVE
  )
  const record = toAuditRecord(decision, { ts: '2026-12-14T00:00:00.000Z', confirmed: false })
  assert.equal(record.ts, '2026-12-14T00:00:00.000Z')
  assert.equal(record.channel, IPC.gitDiff)
  assert.equal(record.capability, 'destructive')
  assert.equal(record.baseCapability, 'read')
  assert.equal(record.action, 'allow')
  assert.equal(record.mode, 'observe')
  assert.ok(record.reasons.includes('path-escape'))
  assert.equal(record.paths.length, 1)
  assert.equal(record.paths[0].inside, false)
  assert.equal(record.paths[0].argument, 'path')
  assert.equal(record.outsideRoots, true)
  assert.equal(record.confirmed, false)
  assert.deepEqual(record.switches, {
    audit: true,
    enforce: false,
    requireConfirmation: false
  })
})
