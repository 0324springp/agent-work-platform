/**
 * 首次运行向导的持久化（渲染层）。
 *
 * 只记一件事：这个用户是不是已经「用过」向导（走完或点过跳过）。
 * 记这个是为了不再反复强推；其余状态不落盘，
 * 每次打开向导都从第一步重新走一遍，避免恢复到一半的奇怪状态。
 */
import {
  ONBOARDING_STORAGE_KEY,
  parseOnboardingProgress,
  serializeOnboardingProgress,
  type OnboardingProgress,
  type OnboardingState
} from '@awp/core'

/** 读进度；读不到或坏了都当作「第一次运行」 */
export function readOnboardingProgress(): OnboardingProgress | null {
  try {
    return parseOnboardingProgress(window.localStorage.getItem(ONBOARDING_STORAGE_KEY))
  } catch {
    return null
  }
}

/** 写进度；存储不可用时忽略（不能因为存不进去就卡住向导） */
export function writeOnboardingProgress(state: OnboardingState): void {
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, serializeOnboardingProgress(state))
  } catch {
    /* 存储不可用时忽略 */
  }
}
