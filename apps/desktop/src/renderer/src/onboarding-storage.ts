/**
 * 首次运行向导的持久化（渲染层）。
 *
 * 向导进度保存在 localStorage，归档授权以主进程为准。旧版向导只写了前者。
 */
import {
  ONBOARDING_STORAGE_KEY,
  parseOnboardingProgress,
  serializeOnboardingProgress,
  type ArchivePrivacy,
  type AwpApi,
  type OnboardingProgress,
  migrateLegacyArchiveConsent,
  type OnboardingState
} from '@awp/core'

/** 读进度；读不到或坏了都当作「第一次运行」 */
function readStoredProgress(): OnboardingProgress | null {
  try {
    return parseOnboardingProgress(window.localStorage.getItem(ONBOARDING_STORAGE_KEY))
  } catch {
    return null
  }
}

type ArchiveSettings = Pick<AwpApi['settings'], 'getArchivePrivacy' | 'setArchiveEnabled'>

/** 只迁移有明确选择的旧向导。已有主进程决定时，绝不用旧进度覆盖它。 */
export async function loadArchivePrivacy(
  settings: ArchiveSettings,
  progress = readStoredProgress()
): Promise<ArchivePrivacy> {
  const privacy = await settings.getArchivePrivacy()
  if (!progress) return privacy
  const migration = migrateLegacyArchiveConsent(privacy, progress.privacyDecided, progress.privacyAccepted)
  if (!migration) return privacy
  await settings.setArchiveEnabled(migration.enabled)
  return settings.getArchivePrivacy()
}

/** 本地缓存可能被清除或写失败。打开向导时仍按主进程的实际选择恢复。 */
export function readOnboardingProgress(privacy: ArchivePrivacy): OnboardingProgress | null {
  const progress = readStoredProgress()
  if (!progress && privacy.decision === 'pending') return null
  return {
    version: 1,
    step: progress?.step ?? 'detect',
    used: progress?.used ?? false,
    updatedAt: progress?.updatedAt ?? 0,
    privacyDecided: privacy.decision !== 'pending',
    privacyAccepted: privacy.decision === 'accepted'
  }
}

/** 设置页改选后也刷新向导缓存，保留 used 和步骤。 */
export function syncPrivacyProgress(privacy: ArchivePrivacy): void {
  const progress = readOnboardingProgress(privacy)
  if (!progress) return
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify({ ...progress, updatedAt: Date.now() }))
  } catch {
    /* 主进程已持久化选择，缓存不可用不影响授权。 */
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
