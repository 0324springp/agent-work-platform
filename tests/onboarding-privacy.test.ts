import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ONBOARDING_STEP_ORDER,
  canAdvance,
  createOnboardingState,
  onboardingReducer,
  parseOnboardingProgress,
  restoreOnboardingState,
  serializeOnboardingProgress,
  shouldAutoOpenWizard
} from '../packages/core/src/onboarding'

test('P2-6：向导第一步是隐私告知，初始未表达选择', () => {
  const state = createOnboardingState(1)
  assert.equal(state.step, 'privacy')
  assert.equal(state.privacyDecided, false)
  assert.equal(state.privacyAccepted, false)
  assert.deepEqual([...ONBOARDING_STEP_ORDER][0], 'privacy')
})

test('P2-6：不表达选择就不能进入下一步，表达后才能继续', () => {
  let state = createOnboardingState(1)
  assert.equal(canAdvance(state), false)
  // 不该被绕过：直接 next 无效
  assert.equal(onboardingReducer(state, { type: 'next' }).step, 'privacy')

  state = onboardingReducer(state, { type: 'privacy-accept' })
  assert.equal(state.privacyDecided, true)
  assert.equal(state.privacyAccepted, true)
  assert.equal(canAdvance(state), true)
  assert.equal(onboardingReducer(state, { type: 'next' }).step, 'detect')
})

test('P2-6：拒绝也算表达过选择，同样能继续走向导', () => {
  let state = onboardingReducer(createOnboardingState(1), { type: 'privacy-decline' })
  assert.equal(state.privacyDecided, true)
  assert.equal(state.privacyAccepted, false)
  assert.equal(canAdvance(state), true)
  assert.equal(onboardingReducer(state, { type: 'next' }).step, 'detect')
})

test('P2-6：表达过选择后，选择被持久记住且不再自动弹', () => {
  // 走完向导的场景
  let done = onboardingReducer(createOnboardingState(1), { type: 'privacy-accept' })
  done = onboardingReducer(done, { type: 'skip' })
  const progress = parseOnboardingProgress(serializeOnboardingProgress(done))
  assert.ok(progress)
  assert.equal(progress.privacyDecided, true)
  assert.equal(progress.privacyAccepted, true)
  assert.equal(shouldAutoOpenWizard(progress), false)

  // 拒绝并走完（或跳过）的场景：同样不再弹
  let declined = onboardingReducer(createOnboardingState(1), { type: 'privacy-decline' })
  declined = onboardingReducer(declined, { type: 'skip' })
  const declinedProgress = parseOnboardingProgress(serializeOnboardingProgress(declined))
  assert.ok(declinedProgress)
  assert.equal(declinedProgress.privacyDecided, true)
  assert.equal(declinedProgress.privacyAccepted, false)
  assert.equal(shouldAutoOpenWizard(declinedProgress), false)
})

test('P2-6：任意入口拒绝都被记住 —— 跳过向导也等于「不开启归档」', () => {
  // 用户没点同意/拒绝，直接跳过整个向导：privacyDecided 仍是 false，
  // 所以下次启动还会再问一次 —— 这是刻意的：跳过 ≠ 对数据处理的明确选择。
  const skipped = onboardingReducer(createOnboardingState(1), { type: 'skip' })
  const progress = parseOnboardingProgress(serializeOnboardingProgress(skipped))
  assert.ok(progress)
  assert.equal(progress.privacyDecided, false)
  assert.equal(shouldAutoOpenWizard(progress), true)
})

test('P2-6：点 ✕ 关掉不算选择，下次启动还会告知一次', () => {
  const closed = onboardingReducer(createOnboardingState(1), { type: 'close' })
  assert.equal(closed.privacyDecided, false)
  const progress = parseOnboardingProgress(serializeOnboardingProgress(closed))
  assert.ok(progress)
  assert.equal(shouldAutoOpenWizard(progress), true)
})

test('P2-6：旧版本进度（没有隐私字段）按「未表达」处理，会补一次告知', () => {
  // 模拟 P2-1 时代的记录：只有 version/used/step/updatedAt
  const legacy = JSON.stringify({ version: 1, used: true, step: 'detect', updatedAt: 100 })
  const progress = parseOnboardingProgress(legacy)
  assert.ok(progress)
  assert.equal(progress.used, true)
  assert.equal(progress.privacyDecided, false)
  assert.equal(shouldAutoOpenWizard(progress), true)
})

test('P2-6：恢复状态时保留隐私选择', () => {
  const decided = restoreOnboardingState(
    { version: 1, used: true, step: 'detect', privacyDecided: true, privacyAccepted: false, updatedAt: 9 },
    5
  )
  assert.equal(decided.privacyDecided, true)
  assert.equal(decided.privacyAccepted, false)
  // 表达过选择的重开不再停在隐私页
  assert.equal(decided.step, 'detect')

  const fresh = restoreOnboardingState(null, 5)
  assert.equal(fresh.privacyDecided, false)
  assert.equal(fresh.privacyAccepted, false)
})

test('P2-6：重新开始一轮不重置隐私选择', () => {
  let state = onboardingReducer(createOnboardingState(1), { type: 'privacy-decline' })
  state = onboardingReducer(state, { type: 'skip' })
  const restarted = onboardingReducer(state, { type: 'restart' })
  assert.equal(restarted.step, 'privacy')
  assert.equal(restarted.used, true)
  assert.equal(restarted.privacyDecided, true)
  assert.equal(restarted.privacyAccepted, false)
})

test('P2-6：旧记录停在 detect 时仍能走到 done，步骤序列完整', () => {
  assert.deepEqual(
    [...ONBOARDING_STEP_ORDER],
    ['privacy', 'detect', 'install', 'launch', 'review', 'done']
  )
})
