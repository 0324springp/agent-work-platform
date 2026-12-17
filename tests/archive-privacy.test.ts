import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canReadArchive, resolveArchivePrivacy } from '../packages/core/src/privacy'
import {
  createOnboardingState,
  onboardingReducer,
  parseOnboardingProgress,
  restoreOnboardingState,
  serializeOnboardingProgress,
  shouldAutoOpenWizard
} from '../packages/core/src/onboarding'
import { loadArchivePrivacy, readOnboardingProgress } from '../apps/desktop/src/renderer/src/onboarding-storage'

const pending = { enabled: true, decision: 'pending' } as const
const declined = { enabled: false, decision: 'declined' } as const
const accepted = { enabled: true, decision: 'accepted' } as const

// 每次创建客户端都从同一组持久化字段重新解析，避免让上次渲染的内存状态影响重启结果。
function profile(enabled: string | null = null, consent: string | null = null) {
  const writes: boolean[] = []
  return {
    writes,
    boot: () => ({
      getArchivePrivacy: async () => resolveArchivePrivacy(enabled, consent),
      setArchiveEnabled: async (value: boolean) => {
        writes.push(value)
        enabled = value ? '1' : '0'
        consent = value ? 'accepted' : 'declined'
        return value
      }
    })
  }
}

function legacy(privacyAccepted: boolean) {
  const progress = parseOnboardingProgress(JSON.stringify({
    version: 1, used: true, step: 'detect', privacyDecided: true, privacyAccepted, updatedAt: 9
  }))
  assert.ok(progress)
  return progress
}

test('全新安装默认开启偏好，尚未同意不能读，也不代写选择', async () => {
  const user = profile()
  const state = await loadArchivePrivacy(user.boot(), null)
  assert.deepEqual(state, pending)
  assert.equal(canReadArchive(state), false)
  assert.deepEqual(user.writes, [])
  assert.equal(shouldAutoOpenWizard(readOnboardingProgress(state)), true)
  assert.equal(restoreOnboardingState(readOnboardingProgress(state)).step, 'privacy')
})

test('首次明确同意后可读，重启仍可读，即使本地向导缓存丢失', async () => {
  const user = profile()
  await user.boot().setArchiveEnabled(true)
  const state = await loadArchivePrivacy(user.boot(), null)
  assert.deepEqual(state, accepted)
  assert.equal(canReadArchive(state), true)
  assert.equal(restoreOnboardingState(readOnboardingProgress(state)).step, 'detect')
  assert.deepEqual(user.writes, [true])
})

test('首次拒绝后多次重启都不能读，过时的向导同意缓存也不能偷偷重开', async () => {
  const user = profile()
  await user.boot().setArchiveEnabled(false)
  for (const progress of [null, legacy(true), legacy(false)]) {
    const state = await loadArchivePrivacy(user.boot(), progress)
    assert.deepEqual(state, declined)
    assert.equal(canReadArchive(state), false)
    assert.equal(restoreOnboardingState(readOnboardingProgress(state)).step, 'detect')
  }
  assert.deepEqual(user.writes, [false])
})

test('旧版只有向导拒绝记录或与开关 1 冲突，先禁止读取再迁移一次，重启保持关闭', async () => {
  for (const oldSwitch of [null, '1']) {
    const user = profile(oldSwitch)
    assert.equal(canReadArchive(await user.boot().getArchivePrivacy()), false)
    const state = await loadArchivePrivacy(user.boot(), legacy(false))
    assert.deepEqual(state, declined)
    assert.deepEqual(await loadArchivePrivacy(user.boot(), null), declined)
    assert.deepEqual(await loadArchivePrivacy(user.boot(), legacy(false)), declined)
    assert.deepEqual(user.writes, [false])
  }
})

test('旧版显式关闭优先于向导同意，只有后来在设置手动开启才允许读取', async () => {
  const user = profile('0')
  assert.deepEqual(await loadArchivePrivacy(user.boot(), legacy(true)), declined)
  assert.deepEqual(user.writes, [])
  await user.boot().setArchiveEnabled(true)
  const state = await loadArchivePrivacy(user.boot(), legacy(false))
  assert.deepEqual(state, accepted)
  assert.equal(canReadArchive(state), true)
  assert.deepEqual(user.writes, [true])
})

test('旧版明确同意可迁移，在未核对旧选择前不启动归档', async () => {
  const user = profile()
  assert.equal(canReadArchive(await user.boot().getArchivePrivacy()), false)
  assert.deepEqual(await loadArchivePrivacy(user.boot(), legacy(true)), accepted)
  assert.deepEqual(await loadArchivePrivacy(user.boot(), legacy(true)), accepted)
  assert.deepEqual(user.writes, [true])
})

test('跳过、点 ✕、旧进度缺字段、损坏的 JSON 和单独的开关 1 都不能推定同意', async () => {
  const user = profile('1')
  const initial = createOnboardingState(1)
  const records = [
    serializeOnboardingProgress(onboardingReducer(initial, { type: 'skip' })),
    serializeOnboardingProgress(onboardingReducer(initial, { type: 'close' })),
    JSON.stringify({ version: 1, used: true, step: 'detect' }),
    JSON.stringify({ version: 1, used: true, step: 'detect', privacyAccepted: true }),
    '{'
  ]
  for (const raw of records) {
    const progress = parseOnboardingProgress(raw)
    const state = await loadArchivePrivacy(user.boot(), progress)
    assert.deepEqual(state, pending)
    assert.equal(canReadArchive(state), false)
    assert.equal(shouldAutoOpenWizard(progress), true)
  }
  assert.deepEqual(user.writes, [])
})

test('拒绝标记优先于默认值，冲突、未知值或不完整授权不允许读', () => {
  assert.deepEqual(resolveArchivePrivacy(null, 'declined'), declined)
  assert.deepEqual(resolveArchivePrivacy('1', 'declined'), declined)
  assert.deepEqual(resolveArchivePrivacy('0', 'accepted'), declined)
  assert.deepEqual(resolveArchivePrivacy('invalid', 'accepted'), declined)
  assert.deepEqual(resolveArchivePrivacy('1', 'invalid'), declined)
  assert.equal(canReadArchive(resolveArchivePrivacy(null, 'accepted')), false)
})

test('迁移拒绝时写入失败不假报成功，也不会把待确认提升为授权', async () => {
  const settings = profile().boot()
  settings.setArchiveEnabled = async () => { throw new Error('写入失败') }
  await assert.rejects(loadArchivePrivacy(settings, legacy(false)), /写入失败/)
  assert.equal(canReadArchive(await settings.getArchivePrivacy()), false)
})
