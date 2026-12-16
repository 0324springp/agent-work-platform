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
  shouldAutoOpenWizard,
  type OnboardingState
} from '../packages/core/src/onboarding'

/** 走完一整轮：隐私告知 → 检测 → 安装指引 → 拉起 → 审阅 → 完成 */
function runToReview(start: OnboardingState, demo: boolean): OnboardingState {
  let state = start
  // P2-6：向导第一步是隐私告知，表达选择后才能继续
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  if (demo) state = onboardingReducer(state, { type: 'select-demo' })
  else state = onboardingReducer(state, { type: 'select-agent', agentId: 'claude-code' })
  state = onboardingReducer(state, { type: 'next' })
  return state
}

test('向导初始状态停在隐私告知这一步，且没标记为用过', () => {
  const state = createOnboardingState(1000)
  assert.equal(state.step, 'privacy')
  assert.equal(state.used, false)
  assert.equal(state.completed, false)
  assert.equal(state.skipped, false)
  assert.equal(state.demoMode, false)
  assert.equal(state.selectedAgentId, null)
})

test('逐步推进：隐私告知 → 检测 → 安装指引 → 拉起', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'detect')
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'install')
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'launch')
})

test('没选 Agent 时拉起这一步不能往下走', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'launch')
  assert.equal(canAdvance(state), false)

  const blocked = onboardingReducer(state, { type: 'next' })
  assert.equal(blocked.step, 'launch')
})

test('选了真实 Agent 才能进入审阅这一步', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'select-agent', agentId: 'codex' })
  assert.equal(state.selectedAgentId, 'codex')
  assert.equal(state.demoMode, false)
  assert.equal(canAdvance(state), true)
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'review')
})

test('演示模式不需要装任何 Agent 也能进审阅', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'select-demo' })
  assert.equal(state.demoMode, true)
  assert.equal(state.selectedAgentId, null)
  assert.equal(canAdvance(state), true)
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'review')
})

test('演示模式要审过至少一处改动才算走完审阅', () => {
  const state = runToReview(createOnboardingState(1), true)
  assert.equal(state.step, 'review')
  assert.equal(canAdvance(state), false)

  const after = onboardingReducer(state, { type: 'demo-hunk-reviewed' })
  assert.equal(after.demoReviewedHunks, 1)
  assert.equal(canAdvance(after), true)
  assert.equal(onboardingReducer(after, { type: 'next' }).step, 'done')
})

test('真实路径要看到改动、或用户确认没有改动，才算走完审阅', () => {
  const state = runToReview(createOnboardingState(1), false)
  assert.equal(canAdvance(state), false)

  const seen = onboardingReducer(state, { type: 'live-changes-detected' })
  assert.equal(canAdvance(seen), true)

  const acknowledged = onboardingReducer(state, { type: 'acknowledge-no-changes' })
  assert.equal(canAdvance(acknowledged), true)
})

test('跳过会记住「已经用过」，以后不再自动弹', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'skip' })
  assert.equal(state.skipped, true)
  assert.equal(state.completed, false)
  assert.equal(state.used, true)

  const progress = parseOnboardingProgress(serializeOnboardingProgress(state))
  assert.ok(progress)
  assert.equal(progress.used, true)
  assert.equal(shouldAutoOpenWizard(progress), false)
})

test('走完一整轮同样标记为用过', () => {
  let state = createOnboardingState(1)
  state = runToReview(state, true)
  state = onboardingReducer(state, { type: 'demo-hunk-reviewed' })
  state = onboardingReducer(state, { type: 'next' })
  assert.equal(state.step, 'done')
  state = onboardingReducer(state, { type: 'finish' })
  assert.equal(state.completed, true)
  assert.equal(state.used, true)
  assert.equal(state.skipped, false)
})

test('可以往回走，且往回走不影响「用过」的标记', () => {
  let state = createOnboardingState(1)
  state = runToReview(state, true)
  state = onboardingReducer(state, { type: 'back' })
  assert.equal(state.step, 'launch')
  state = onboardingReducer(state, { type: 'back' })
  assert.equal(state.step, 'install')
  state = onboardingReducer(state, { type: 'back' })
  assert.equal(state.step, 'detect')
  const atStart = onboardingReducer(state, { type: 'back' })
  assert.equal(atStart.step, 'privacy')
})

test('重新打开向导不会把「用过」的标记抹掉', () => {
  let state = createOnboardingState(1)
  state = onboardingReducer(state, { type: 'skip' })
  const reopened = onboardingReducer(state, { type: 'open' })
  assert.equal(reopened.used, true)
  const restarted = onboardingReducer(reopened, { type: 'restart' })
  assert.equal(restarted.used, true)
  assert.equal(restarted.step, 'privacy')
})

test('进度能原样存取', () => {
  let state = createOnboardingState(42)
  state = onboardingReducer(state, { type: 'privacy-accept' })
  state = onboardingReducer(state, { type: 'next' })
  state = onboardingReducer(state, { type: 'next' })
  const raw = serializeOnboardingProgress(state)
  const parsed = parseOnboardingProgress(raw)
  assert.ok(parsed)
  assert.equal(parsed.version, 1)
  assert.equal(parsed.used, false)
  assert.equal(parsed.step, 'install')
})

test('进度损坏时当作第一次运行，不把用户卡住', () => {
  assert.equal(parseOnboardingProgress(null), null)
  assert.equal(parseOnboardingProgress(''), null)
  assert.equal(parseOnboardingProgress('{ 不是 json'), null)
  assert.equal(parseOnboardingProgress(JSON.stringify({ version: 2, used: true })), null)
  assert.equal(parseOnboardingProgress(JSON.stringify({ version: 1, step: 'nowhere' })), null)
  assert.equal(shouldAutoOpenWizard(parseOnboardingProgress('{ 不是 json')), true)
})

test('该不该自动弹：没用过就弹，用过就不弹', () => {
  assert.equal(shouldAutoOpenWizard(null), true)
  assert.equal(
    shouldAutoOpenWizard({ version: 1, used: false, step: 'detect', privacyDecided: true, privacyAccepted: true, updatedAt: 0 }),
    true
  )
  assert.equal(
    shouldAutoOpenWizard({ version: 1, used: true, step: 'detect', privacyDecided: true, privacyAccepted: true, updatedAt: 0 }),
    false
  )
  // P2-6：没表达过隐私选择时，即使 used=true 也要弹
  assert.equal(
    shouldAutoOpenWizard({ version: 1, used: true, step: 'detect', privacyDecided: false, privacyAccepted: false, updatedAt: 0 }),
    true
  )
})

test('恢复状态：每次打开都从第一步开始，但「用过」的标记要留着', () => {
  const fresh = restoreOnboardingState(null, 5)
  assert.equal(fresh.step, 'privacy')
  assert.equal(fresh.used, false)

  const used = restoreOnboardingState(
    { version: 1, used: true, step: 'review', privacyDecided: true, privacyAccepted: true, updatedAt: 9 },
    5
  )
  // P2-6：表达过选择的用户重开向导不再看到隐私页，直接落在检测
  assert.equal(used.step, 'detect')
  assert.equal(used.used, true)
  assert.equal(used.privacyDecided, true)

  // 上次没走完（停在安装指引）也回到第一步：不恢复到中途，避免前提丢失
  const half = restoreOnboardingState(
    { version: 1, used: false, step: 'install', privacyDecided: false, privacyAccepted: false, updatedAt: 9 },
    5
  )
  assert.equal(half.step, 'privacy')
  assert.equal(half.used, false)
})

test('步骤顺序固定，向导不会跳过任何一步', () => {
  assert.deepEqual([...ONBOARDING_STEP_ORDER], ['privacy', 'detect', 'install', 'launch', 'review', 'done'])
})
