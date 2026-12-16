/**
 * 首次运行向导的状态机（纯逻辑，不依赖 React / Electron）。
 *
 * 为什么要单独一个模块：
 * - 界面在 apps/desktop/src/renderer 里，但「什么时候弹、走到哪一步、
 *   能不能跳过、记住什么」这些规则必须能单测，所以放到 core 的纯函数里；
 * - 渲染层只负责把状态画出来、把用户动作翻译成事件。
 *
 * 产品约束（来自开发计划 P2-1）：
 * - 目标是让新用户走完「检测 → 缺什么给安装指引 → 拉起一个 Agent → 审阅一次 diff」；
 * - 每一步都要有明确的下一步出口，不允许出现只有信息没有出口的页面；
 * - 向导可跳过，跳过之后不再自动强推（靠 used 标记记住）。
 *
 * 边界：本模块**不碰能力闸门**。向导里的动作要么走既有 IPC 通道
 * （自然受闸门管辖），要么是纯本地状态变更（演示模式），不会绕过
 * packages/core/src/capabilities.ts 与 operations.ts 的语义。
 */

/** 向导的步骤 */
export type OnboardingStepId = 'detect' | 'install' | 'launch' | 'review' | 'done'

/** 步骤顺序（最后一步 done 是终点） */
export const ONBOARDING_STEP_ORDER: readonly OnboardingStepId[] = [
  'detect',
  'install',
  'launch',
  'review',
  'done'
]

export interface OnboardingStepInfo {
  id: OnboardingStepId
  /** 界面上的步骤名 */
  title: string
  /** 这一步要达成的事 */
  goal: string
}

/** 每个步骤的说明文案（界面直接用，不再另写一份） */
export const ONBOARDING_STEPS: Record<OnboardingStepId, OnboardingStepInfo> = {
  detect: {
    id: 'detect',
    title: '检测',
    goal: '看看本机已经装了哪些编程 Agent'
  },
  install: {
    id: 'install',
    title: '安装指引',
    goal: '缺什么就照官方说明装 —— 本应用不代你下载、不代你执行'
  },
  launch: {
    id: 'launch',
    title: '拉起',
    goal: '在一个工作区里把一个 Agent 跑起来'
  },
  review: {
    id: 'review',
    title: '审阅',
    goal: '看一次 Agent 改了什么，决定留下还是撤掉'
  },
  done: {
    id: 'done',
    title: '完成',
    goal: '第一轮走完了'
  }
}

/** 步骤在序列中的下标；未知步骤一律按 0 处理 */
export function onboardingStepIndex(step: OnboardingStepId): number {
  const index = ONBOARDING_STEP_ORDER.indexOf(step)
  return index < 0 ? 0 : index
}

/** 向导状态 */
export interface OnboardingState {
  /** 当前停在哪一步 */
  step: OnboardingStepId
  /** 本轮是否走完了 */
  completed: boolean
  /** 本轮是不是被跳过的 */
  skipped: boolean
  /**
   * 用户是不是已经「用过」向导（完成或跳过）。
   * 为 true 以后不再自动弹出，但空状态里仍然可以手动重开。
   */
  used: boolean
  /** 选了哪个真实 Agent；null 表示走演示模式 */
  selectedAgentId: string | null
  /** 是否走演示模式（桩 Agent，不落盘真实仓库） */
  demoMode: boolean
  /** 演示模式下已经审阅过的 hunk 数 */
  demoReviewedHunks: number
  /** 真实路径下是否已经看到过真实改动 */
  liveChangesSeen: boolean
  /** 真实路径下用户是否确认「这次没有改动，也算完成」 */
  liveAcknowledged: boolean
  /** 最近一次变更时间 */
  updatedAt: number
}

/** 初始状态 */
export function createOnboardingState(now: number = Date.now()): OnboardingState {
  return {
    step: 'detect',
    completed: false,
    skipped: false,
    used: false,
    selectedAgentId: null,
    demoMode: false,
    demoReviewedHunks: 0,
    liveChangesSeen: false,
    liveAcknowledged: false,
    updatedAt: now
  }
}

/** 向导里会发生的事 */
export type OnboardingEvent =
  /** 打开向导（不改变 used：手动重开不算「没用过」） */
  | { type: 'open' }
  /** 关掉向导但没走完：不算跳过，下次启动还会提示 */
  | { type: 'close' }
  /** 跳过：记住「用过」，以后不再自动弹 */
  | { type: 'skip' }
  /** 下一步 */
  | { type: 'next' }
  /** 上一步 */
  | { type: 'back' }
  /** 选一个真实 Agent */
  | { type: 'select-agent'; agentId: string }
  /** 选演示模式（桩 Agent） */
  | { type: 'select-demo' }
  /** 演示模式下又审阅了一个 hunk */
  | { type: 'demo-hunk-reviewed' }
  /** 真实路径下检测到改动 */
  | { type: 'live-changes-detected' }
  /** 真实路径下用户确认「没有改动也算完成」 */
  | { type: 'acknowledge-no-changes' }
  /** 完成整轮 */
  | { type: 'finish' }
  /** 重新开始一轮（保留 used 标记） */
  | { type: 'restart' }

/** 当前这一步能不能往前走 */
export function canAdvance(state: OnboardingState): boolean {
  switch (state.step) {
    case 'detect':
    case 'install':
      return true
    case 'launch':
      // 必须先决定用哪个 Agent（真实或演示），否则这一步没有意义
      return state.demoMode || state.selectedAgentId !== null
    case 'review':
      return canFinishReview(state)
    case 'done':
      return false
    default:
      return false
  }
}

/** 审阅这一步算不算完成 */
export function canFinishReview(state: OnboardingState): boolean {
  if (state.demoMode) return state.demoReviewedHunks > 0
  return state.liveChangesSeen || state.liveAcknowledged
}

/**
 * 状态机 reducer。
 *
 * 纯函数：给定同样的 state 与 event 一定得到同样的结果，界面里怎么点都不影响它。
 */
export function onboardingReducer(
  state: OnboardingState,
  event: OnboardingEvent,
  now: number = Date.now()
): OnboardingState {
  const touch = (patch: Partial<OnboardingState>): OnboardingState => ({
    ...state,
    ...patch,
    updatedAt: now
  })

  switch (event.type) {
    case 'open':
    case 'close':
      // 只更新时间戳：跳过与否是另外两个事件决定的
      return touch({})

    case 'skip':
      return touch({ skipped: true, completed: false, used: true })

    case 'next': {
      if (!canAdvance(state)) return state
      const index = onboardingStepIndex(state.step)
      const nextStep = ONBOARDING_STEP_ORDER[index + 1]
      if (!nextStep) return state
      return touch({ step: nextStep })
    }

    case 'back': {
      const index = onboardingStepIndex(state.step)
      if (index <= 0) return state
      const prevStep = ONBOARDING_STEP_ORDER[index - 1]
      if (!prevStep) return state
      return touch({ step: prevStep })
    }

    case 'select-agent':
      return touch({ selectedAgentId: event.agentId, demoMode: false })

    case 'select-demo':
      return touch({ demoMode: true, selectedAgentId: null })

    case 'demo-hunk-reviewed':
      return touch({ demoReviewedHunks: state.demoReviewedHunks + 1 })

    case 'live-changes-detected':
      return touch({ liveChangesSeen: true })

    case 'acknowledge-no-changes':
      return touch({ liveAcknowledged: true })

    case 'finish':
      return touch({ step: 'done', completed: true, skipped: false, used: true })

    case 'restart':
      return {
        ...createOnboardingState(now),
        // 重新开始不改变「用过」标记：已经跳过的人不该被重新强推
        used: state.used
      }

    default:
      return state
  }
}

/* ------------------------------------------------------------------ */
/* 持久化：记住「已经用过」，别反复强推                                */
/* ------------------------------------------------------------------ */

/** localStorage 里的键名 */
export const ONBOARDING_STORAGE_KEY = 'awp.onboarding.v1'

/** 持久化的进度 */
export interface OnboardingProgress {
  version: 1
  /** 用户是否已经用过向导 */
  used: boolean
  /** 上次停在哪一步（用于继续而不是重头再来） */
  step: OnboardingStepId
  updatedAt: number
}

/**
 * 解析持久化的进度。
 *
 * 任何异常（没有记录 / JSON 坏了 / 版本不认识 / 步骤不认识）都返回 null，
 * 也就是「当作第一次运行」——宁可多提示一次，也不要因为数据坏了就把用户卡住。
 */
export function parseOnboardingProgress(raw: string | null | undefined): OnboardingProgress | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  if (record.version !== 1) return null
  const step = record.step
  if (typeof step !== 'string' || !ONBOARDING_STEP_ORDER.includes(step as OnboardingStepId)) {
    return null
  }
  return {
    version: 1,
    used: record.used === true,
    step: step as OnboardingStepId,
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0
  }
}

/** 把当前状态序列化成可持久化的字符串 */
export function serializeOnboardingProgress(state: OnboardingState): string {
  const progress: OnboardingProgress = {
    version: 1,
    used: state.used,
    step: state.step,
    updatedAt: state.updatedAt
  }
  return JSON.stringify(progress)
}

/**
 * 这次启动要不要自动弹向导。
 *
 * 规则：从来没有进度记录 → 弹；已经用过（完成或跳过）→ 不弹；
 * 上次开了但没走完 → 弹（这是首次体验流程的续跑，不是「强推」，
 * 因为用户明确点过「跳过」就会把 used 置为 true）。
 */
export function shouldAutoOpenWizard(progress: OnboardingProgress | null): boolean {
  if (!progress) return true
  return !progress.used
}

/**
 * 用持久化的进度恢复一个状态（没进度就是全新状态）。
 *
 * 只恢复「用过没有」这一条：每次打开向导都从第一步重新走一遍。
 * 不恢复到中途那一步 —— 中途的步骤依赖本次的选择（选了哪个 Agent、走不走演示），
 * 那些没有落盘，恢复到中途会出现「停在这一步但前提没了」的情况。
 */
export function restoreOnboardingState(
  progress: OnboardingProgress | null,
  now: number = Date.now()
): OnboardingState {
  const base = createOnboardingState(now)
  if (!progress) return base
  return {
    ...base,
    used: progress.used,
    updatedAt: progress.updatedAt || base.updatedAt
  }
}
