import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeFile, ChangeSet, ChangeSetDetail } from '@awp/core'
import {
  ONBOARDING_STEP_ORDER,
  ONBOARDING_STEPS,
  canAdvance,
  onboardingReducer,
  restoreOnboardingState,
  type OnboardingEvent,
  type OnboardingState
} from '@awp/core'
import {
  DEMO_AGENT_NAME,
  DEMO_TERMINAL_LINES,
  DEMO_WORKSPACE_NAME,
  buildInstallGuideViews,
  createDemoFiles
} from '@awp/registry'
import { cn } from '@awp/ui'
import { archiveSourceDirs, PRIVACY_FACTS } from './PrivacyNotice'
import { readOnboardingProgress, writeOnboardingProgress } from '../onboarding-storage'
import { runConfirmed, useApp } from '../store'
import { PatchLines } from './DiffPatch'
import { InstallGuideList } from './InstallGuideCard'

/** 真实 Agent 第一次跑的任务：只新增一个小文件，方便看清 diff、也方便撤掉 */
const REAL_PROMPT =
  '在这个项目里新建一个 AWPDEMO.md 文件，写两行：一行标题「AWP 首次体验」，' +
  '一行说明这是向导自动创建的文件。写完就停下，不要做其它改动。'

export function FirstRunWizard({ onClose }: { onClose: () => void }) {
  const agents = useApp((state) => state.agents)
  const workspaces = useApp((state) => state.workspaces)
  const addWorkspace = useApp((state) => state.addWorkspace)
  const refreshAgents = useApp((state) => state.refreshAgents)
  const dispatchSession = useApp((state) => state.dispatchSession)

  const [state, setState] = useState<OnboardingState>(() =>
    restoreOnboardingState(readOnboardingProgress())
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string>('')
  const [demoFiles, setDemoFiles] = useState<ChangeFile[]>(() => createDemoFiles())
  const [sets, setSets] = useState<ChangeSet[]>([])
  const [detail, setDetail] = useState<ChangeSetDetail | null>(null)

  // 最新状态同时放在 ref 里：事件处理里要拿到「当前状态」算下一步
  const stateRef = useRef(state)

  const dispatch = useCallback((event: OnboardingEvent) => {
    const next = onboardingReducer(stateRef.current, event)
    if (next === stateRef.current) return
    stateRef.current = next
    // 立刻落盘：跳过 / 完成时组件马上会被卸载，useEffect 不一定来得及跑
    writeOnboardingProgress(next)
    setState(next)
  }, [])

  const availableAgents = useMemo(() => agents.filter((agent) => agent.available), [agents])
  const guideViews = useMemo(() => buildInstallGuideViews(agents), [agents])
  const selectedAgent = useMemo(
    () => availableAgents.find((agent) => agent.id === state.selectedAgentId) ?? null,
    [availableAgents, state.selectedAgentId]
  )

  const step = state.step
  const info = ONBOARDING_STEPS[step]
  const stepIndex = ONBOARDING_STEP_ORDER.indexOf(step)

  const finish = (): void => {
    dispatch({ type: 'finish' })
    onClose()
  }

  const skip = (): void => {
    dispatch({ type: 'skip' })
    onClose()
  }

  const dismiss = (): void => {
    dispatch({ type: 'close' })
    onClose()
  }

  /* --------------------------- 真实路径：拉起 Agent --------------------------- */

  const launch = async (): Promise<void> => {
    if (!state.selectedAgentId) return
    const workspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]
    if (!workspace) {
      setError('先选一个工作区目录：Agent 需要在目录里干活')
      return
    }
    setBusy(true)
    setError(null)
    const ok = await dispatchSession(state.selectedAgentId, workspace.id, REAL_PROMPT)
    setBusy(false)
    if (!ok) {
      setError('这个 Agent 没能拉起来，换一个试试，或用演示模式先走一遍')
      return
    }
    dispatch({ type: 'next' })
  }

  /* --------------------------- 真实路径：审阅改动 --------------------------- */

  // 审阅这一步轮询改动集合：Agent 什么时候改完文件不由我们决定
  useEffect(() => {
    if (step !== 'review' || state.demoMode) return undefined
    let alive = true
    const load = async (): Promise<void> => {
      const next = await window.awp.changes.list()
      if (!alive) return
      setSets(next)
    }
    void load()
    const timer = window.setInterval(() => {
      void load()
    }, 2000)
    const off = window.awp.onChangesChanged(() => {
      void load()
    })
    return () => {
      alive = false
      window.clearInterval(timer)
      off()
    }
  }, [step, state.demoMode])

  // 自动打开要审阅的改动集合：优先有文件的那一个
  useEffect(() => {
    if (step !== 'review' || state.demoMode) return undefined
    const target = sets.find((item) => item.filesCount > 0) ?? sets[0]
    if (!target) return undefined
    if (detail?.set.id === target.id) return undefined
    let alive = true
    void window.awp.changes.get(target.id).then((next) => {
      if (alive) setDetail(next)
    })
    return () => {
      alive = false
    }
  }, [sets, step, state.demoMode, detail?.set.id])

  const openDetail = async (changeSetId: string): Promise<void> => {
    const next = await window.awp.changes.get(changeSetId)
    setDetail(next)
  }

  // 真实改动的接受 / 回滚：走既有通道与二次确认，不绕过能力闸门
  const reviewHunk = async (
    file: ChangeFile,
    index: number,
    action: 'accept' | 'revert'
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await runConfirmed(() =>
        action === 'accept'
          ? window.awp.changes.acceptHunk(file.id, index)
          : window.awp.changes.revertHunk(file.id, index)
      )
      setDetail(next)
      dispatch({ type: 'live-changes-detected' })
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }

  /* --------------------------- 演示路径：审阅样例改动 --------------------------- */

  const demoHunk = (file: ChangeFile, index: number, action: 'accept' | 'revert'): void => {
    const firstDecision = file.hunks.find((hunk) => hunk.index === index)?.status === 'pending'
    setDemoFiles((files) =>
      files.map((item) => {
        if (item.id !== file.id) return item
        const hunks = item.hunks.map((hunk) =>
          hunk.index === index
            ? { ...hunk, status: action === 'accept' ? ('accepted' as const) : ('reverted' as const) }
            : hunk
        )
        const reviewed = hunks.every((hunk) => hunk.status !== 'pending')
          ? action === 'accept'
            ? ('accepted' as const)
            : ('reverted' as const)
          : item.reviewed
        return { ...item, hunks, reviewed }
      })
    )
    if (firstDecision) dispatch({ type: 'demo-hunk-reviewed' })
  }

  /* --------------------------------- 各步内容 --------------------------------- */

  // P2-6：隐私告知。同意 / 关闭都会把选择记进状态机（privacyDecided），
  // 之后不再重复弹；这里只描述当前行为，不替用户做决定。
  const sourceDirs = useMemo(() => archiveSourceDirs(), [])
  const privacyStep = (
    <div className='space-y-3'>
      <div className='text-[12.5px] leading-relaxed text-slate-300'>
        在开始之前，先讲清楚这个应用会怎么处理你电脑里的数据。
      </div>

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>会读取哪些本机文件</div>
        <ul className='space-y-1 font-mono text-[11px] leading-relaxed text-slate-400'>
          {sourceDirs.map((item) => (
            <li key={item.agentId}>
              <span className='text-slate-300'>{item.agentId}</span>：{item.label}
            </li>
          ))}
        </ul>
        <div className='mt-2 text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.what}</div>
      </div>

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>数据会不会离开这台电脑</div>
        <div className='text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.stays}</div>
        <div className='mt-1.5 text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.network}</div>
      </div>

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>第三方 Agent 自己的行为</div>
        <div className='text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.thirdParty}</div>
      </div>

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>你来决定要不要开启</div>
        <div className='text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.onBehavior}</div>
        <div className='mt-1.5 text-[11.5px] leading-relaxed text-slate-400'>{PRIVACY_FACTS.offBehavior}</div>
      </div>
    </div>
  )

  const detectStep = (
    <div className='space-y-3'>
      <div className='flex items-center gap-2 text-[12px]'>
        <span className='rounded bg-[var(--bg-success)] px-2 py-0.5 text-[11px] text-emerald-300'>
          可用 {availableAgents.length} 个
        </span>
        <span className='rounded bg-[var(--bg-muted)] px-2 py-0.5 text-[11px] text-slate-400'>
          未安装 {agents.length - availableAgents.length} 个
        </span>
        <button
          type='button'
          onClick={() => void refreshAgents()}
          className='ml-auto rounded-md px-2 py-1 text-[11.5px] text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-200'
        >
          重新探测
        </button>
      </div>
      <div className='max-h-[280px] overflow-y-auto rounded-lg border border-[var(--border-default)]'>
        {agents.map((agent) => (
          <div
            key={agent.id}
            className='flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 last:border-b-0'
          >
            <div className='min-w-0'>
              <div className='text-[12px] text-slate-200'>{agent.name}</div>
              <div className='truncate text-[10.5px] text-slate-500'>
                {agent.resolvedPath ?? agent.note ?? '本机未找到可执行文件'}
              </div>
            </div>
            <span
              className={cn(
                'shrink-0 rounded px-1.5 py-0.5 text-[10.5px]',
                agent.available
                  ? 'bg-[var(--bg-success)] text-emerald-300'
                  : 'bg-[var(--bg-muted)] text-slate-500'
              )}
            >
              {agent.available ? '可用' : '未安装'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )

  const installStep = (
    <div className='space-y-2.5'>
      <div className='rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2 text-[11.5px] leading-relaxed text-slate-400'>
        本应用不会自动下载、也不会自动执行任何第三方软件。下面给的是官方安装页链接与官方命令，
        请你自己看过官方说明，再复制到终端里执行。
      </div>
      {guideViews.length === 0 ? (
        <div className='rounded-md border border-[var(--bg-success)] bg-[var(--bg-success-soft)] px-3 py-2 text-[12px] text-emerald-300'>
          本机该装的都装好了，下一步直接拉起一个 Agent。
        </div>
      ) : (
        <InstallGuideList views={guideViews} />
      )}
    </div>
  )

  const launchStep = (
    <div className='space-y-3'>
      <div>
        <div className='mb-1.5 text-[12px] text-slate-400'>选一个已安装的 Agent：</div>
        {availableAgents.length === 0 ? (
          <div className='rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2 text-[11.5px] leading-relaxed text-slate-400'>
            本机还没有可用的 Agent。可以回上一步按官方说明装一个，也可以直接用演示模式走一遍。
          </div>
        ) : (
          <div className='grid grid-cols-2 gap-1.5'>
            {availableAgents.map((agent) => (
              <button
                key={agent.id}
                type='button'
                onClick={() => dispatch({ type: 'select-agent', agentId: agent.id })}
                className={cn(
                  'rounded-md border px-2 py-1.5 text-left text-[11.5px]',
                  state.selectedAgentId === agent.id && !state.demoMode
                    ? 'border-[var(--accent)] bg-[var(--bg-primary)] text-white'
                    : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-300 hover:border-[var(--border-strong)]'
                )}
              >
                {agent.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className='mb-1.5 text-[12px] text-slate-400'>工作区（Agent 在这个目录里干活）：</div>
        {workspaces.length === 0 ? (
          <button
            type='button'
            onClick={() => void addWorkspace()}
            className='rounded-md bg-[var(--bg-button)] px-3 py-1.5 text-[11.5px] text-slate-200 hover:bg-[var(--bg-button-hover)]'
          >
            选择工作区目录
          </button>
        ) : (
          <select
            value={workspaceId || workspaces[0].id}
            onChange={(event) => setWorkspaceId(event.target.value)}
            className='w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-2 py-1.5 text-[11.5px] text-slate-300'
          >
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name} · {workspace.path}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className='flex flex-wrap items-center gap-2 pt-1'>
        <button
          type='button'
          disabled={busy || !state.selectedAgentId || state.demoMode}
          onClick={() => void launch()}
          className='rounded-md bg-[var(--bg-primary)] px-3 py-1.5 text-[11.5px] text-white hover:bg-[var(--bg-primary-hover)] disabled:opacity-40'
        >
          {busy ? '正在拉起…' : `拉起 ${selectedAgent?.name ?? 'Agent'}`}
        </button>
        <button
          type='button'
          onClick={() => dispatch({ type: 'select-demo' })}
          className={cn(
            'rounded-md border px-3 py-1.5 text-[11.5px]',
            state.demoMode
              ? 'border-[var(--accent)] bg-[var(--bg-primary)] text-white'
              : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-300 hover:border-[var(--border-strong)]'
          )}
        >
          用演示 Agent 走一遍（不用装任何东西）
        </button>
      </div>
    </div>
  )

  const demoReviewStep = (
    <div className='space-y-3'>
      <div className='rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] p-2.5 font-mono text-[11px] leading-relaxed text-slate-400'>
        {DEMO_TERMINAL_LINES.map((line, index) => (
          <div key={index}>{line}</div>
        ))}
      </div>
      <div className='text-[11.5px] leading-relaxed text-slate-500'>
        下面是演示改动（内置样例，不来自任何真实仓库，也不会写你的磁盘）。逐处决定留下还是撤掉：
      </div>
      {demoFiles.map((file) => (
        <div key={file.path} className='overflow-hidden rounded-lg border border-[var(--border-default)]'>
          <div className='flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3 py-1.5'>
            <span className='font-mono text-[11px] text-slate-300'>{file.path}</span>
            <span className='text-[10.5px] text-slate-500'>
              +{file.additions} / -{file.deletions}
            </span>
          </div>
          <PatchLines
            patch={file.patch ?? ''}
            file={file}
            onHunk={(index, action) => demoHunk(file, index, action)}
          />
        </div>
      ))}
    </div>
  )

  const liveReviewStep = (
    <div className='space-y-3'>
      <div className='text-[11.5px] leading-relaxed text-slate-500'>
        {detail
          ? `改动来自：${detail.set.sessionTitle || detail.set.id}（共 ${detail.files.length} 个文件）`
          : sets.length > 0
            ? '这个改动集合还没有文件，Agent 可能还没动手。'
            : '正在等 Agent 改文件…它改完这里会自动出现。'}
      </div>

      {sets.length > 0 && (
        <div className='flex flex-wrap gap-1.5'>
          {sets.map((item) => (
            <button
              key={item.id}
              type='button'
              onClick={() => void openDetail(item.id)}
              className={cn(
                'rounded-md border px-2 py-1 text-[11px]',
                detail?.set.id === item.id
                  ? 'border-[var(--accent)] bg-[var(--bg-primary)] text-white'
                  : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-400'
              )}
            >
              {item.sessionTitle || item.id.slice(0, 8)}（{item.filesCount}）
            </button>
          ))}
        </div>
      )}

      {detail?.files.map((file) => (
        <div key={file.id} className='overflow-hidden rounded-lg border border-[var(--border-default)]'>
          <div className='flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3 py-1.5'>
            <span className='font-mono text-[11px] text-slate-300'>{file.path}</span>
            <span className='text-[10.5px] text-slate-500'>
              +{file.additions} / -{file.deletions}
            </span>
          </div>
          <PatchLines
            patch={file.patch ?? ''}
            file={file}
            onHunk={(index, action) => void reviewHunk(file, index, action)}
          />
        </div>
      ))}

      <button
        type='button'
        onClick={() => dispatch({ type: 'acknowledge-no-changes' })}
        className='rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[11.5px] text-slate-300 hover:border-[var(--border-strong)]'
      >
        这次 Agent 没有改动文件，也算完成
      </button>
    </div>
  )

  const reviewStep = state.demoMode ? demoReviewStep : liveReviewStep

  const doneStep = (
    <div className='space-y-3'>
      <div className='text-[12.5px] text-slate-200'>第一轮走完了。你已经完成了：</div>
      <div className='space-y-1.5'>
        {ONBOARDING_STEP_ORDER.filter((id) => id !== 'done').map((id, index) => (
          <div
            key={id}
            className='flex items-center gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2'
          >
            <span className='grid size-5 shrink-0 place-items-center rounded-full bg-[var(--bg-button)] text-[10.5px] text-slate-400'>
              {index + 1}
            </span>
            <span className='text-[12px] text-slate-300'>{ONBOARDING_STEPS[id].title}</span>
            <span className='text-[11px] text-slate-500'>{ONBOARDING_STEPS[id].goal}</span>
          </div>
        ))}
      </div>
      {state.demoMode && (
        <div className='rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2 text-[11.5px] leading-relaxed text-slate-400'>
          这一轮走的是演示模式（{DEMO_AGENT_NAME} · {DEMO_WORKSPACE_NAME}），没有启动任何真实程序，也没有动你的磁盘。
          '想用真实 Agent？装好之后回上一步重新拉起即可。'
        </div>
      )}
      <div className='flex flex-wrap gap-2 pt-1'>
        <button
          type='button'
          onClick={() => {
            useApp.getState().setView('workspace')
            finish()
          }}
          className='rounded-md bg-[var(--bg-primary)] px-3 py-1.5 text-[11.5px] text-white hover:bg-[var(--bg-primary-hover)]'
        >
          回到工作区
        </button>
        <button
          type='button'
          onClick={() => {
            useApp.getState().setView('review')
            finish()
          }}
          className='rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[11.5px] text-slate-300 hover:border-[var(--border-strong)]'
        >
          打开审阅
        </button>
      </div>
    </div>
  )

  const body = (
    step === 'privacy'
      ? privacyStep
      : step === 'detect'
      ? detectStep
      : step === 'install'
        ? installStep
        : step === 'launch'
          ? launchStep
          : step === 'review'
            ? reviewStep
            : doneStep
  )

  return (
    <div
      className='fixed inset-0 z-[70] grid place-items-center bg-black/60 backdrop-blur-sm'
      onClick={dismiss}
    >
      <div
        className='flex max-h-[88vh] w-[720px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl'
        onClick={(event) => event.stopPropagation()}
      >
        <div className='flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3'>
          <div>
            <div className='text-[13.5px] font-medium text-slate-200'>
              首次体验 · {info.title}
            </div>
            <div className='text-[11px] text-slate-500'>{info.goal}</div>
          </div>
          <div className='flex items-center gap-2'>
            <div className='flex items-center gap-1'>
              {ONBOARDING_STEP_ORDER.map((id, index) => (
                <span
                  key={id}
                  title={ONBOARDING_STEPS[id].title}
                  className={cn(
                    'size-1.5 rounded-full',
                    index <= stepIndex
                      ? 'bg-[var(--accent)]'
                      : 'bg-[var(--bg-muted)]'
                  )}
                />
              ))}
            </div>
            <button
              type='button'
              title='先关掉（下次启动还会提示；想不再提示请点「跳过」）'
              onClick={dismiss}
              className='rounded-md px-2 py-1.5 text-[13px] text-slate-500 hover:bg-[var(--border-default)] hover:text-slate-200'
            >
              ✕
            </button>
          </div>
        </div>

        <div className='flex-1 overflow-y-auto p-4'>{body}</div>

        {error && (
          <div className='mx-4 mb-2 rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3 py-2 text-[11.5px] text-rose-200'>
            {error}
          </div>
        )}

        <div className='flex items-center justify-between border-t border-[var(--border-default)] px-4 py-2.5'>
          <button
            type='button'
            onClick={skip}
            title={
              step === 'privacy'
                ? '跳过整个向导；数据读取的选择下次启动还会再问一次'
                : undefined
            }
            className='rounded-md px-2 py-1.5 text-[11.5px] text-slate-500 hover:bg-[var(--border-hover)] hover:text-slate-300'
          >
            {step === 'privacy' ? '跳过向导' : '跳过（以后不再自动提示）'}
          </button>
          <div className='flex items-center gap-2'>
            {step === 'privacy' ? (
              <>
                <button
                  type='button'
                  onClick={() => dispatch({ type: 'privacy-accept' })}
                  className='rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[11.5px] text-white hover:bg-[var(--bg-primary-hover)]'
                >
                  开启归档读取
                </button>
                <button
                  type='button'
                  onClick={() => dispatch({ type: 'privacy-decline' })}
                  className='rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-1.5 text-[11.5px] text-slate-300 hover:border-[var(--border-strong)]'
                >
                  关闭，继续使用
                </button>
              </>
            ) : (
              <>
                {stepIndex > 0 && (
              <button
                type='button'
                onClick={() => dispatch({ type: 'back' })}
                className='rounded-md px-3 py-1.5 text-[11.5px] text-slate-400 hover:bg-[var(--border-hover)] hover:text-slate-200'
              >
                上一步
              </button>
            )}
            {step === 'done' ? (
              <button
                type='button'
                onClick={finish}
                className='rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[11.5px] text-white hover:bg-[var(--bg-primary-hover)]'
              >
                完成
              </button>
            ) : (
              <button
                type='button'
                disabled={!canAdvance(state)}
                onClick={() => dispatch({ type: 'next' })}
                className='rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[11.5px] text-white hover:bg-[var(--bg-primary-hover)] disabled:opacity-40'
              >
                下一步
              </button>
            )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
