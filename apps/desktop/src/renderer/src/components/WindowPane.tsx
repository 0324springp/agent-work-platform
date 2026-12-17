import { useEffect, useRef, useState } from 'react'
import type { SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, findWorkspace, runConfirmed, useApp } from '../store'
import { STATUS_LABEL, StatusDot } from './StatusDot'

type ThumbState = 'idle' | 'live' | 'unavailable'
type PreviewMode = 'thumbnail' | 'embed'

export function WindowPane({ session, visible }: { session: SessionRecord; visible: boolean }) {
  const { agents, workspaces, stopSession, restartSession, relaunchSession, focusWindow } = useApp()
  const agent = findAgent(agents, session.agentId)
  const workspace = findWorkspace(workspaces, session.workspaceId)
  const running = session.status === 'running'
  const previewRef = useRef<HTMLDivElement>(null)
  const [thumbState, setThumbState] = useState<ThumbState>('idle')
  const [embedState, setEmbedState] = useState<ThumbState>('idle')
  // 默认一律用 DWM 缩略图：不受 SetParent / DirectComposition 合成影响，开箱不黑屏。
  // 需要直接操作原窗口时，用户可手动点「嵌入窗口」切换（失败会自动回退）。
  const [mode, setMode] = useState<PreviewMode>('thumbnail')
  const [notice, setNotice] = useState<string | null>(null)
  const [relaunchAvailable, setRelaunchAvailable] = useState(false)
  const bridgeStatus = useApp((state) => state.bridgeStatus)
  const offline = bridgeStatus?.status === 'reconnecting' || bridgeStatus?.status === 'unavailable'
  const embedIntent = useRef(0)
  const [embedding, setEmbedding] = useState(false)

  useEffect(() => {
    const off = window.awp.onEmbedLost((event) => {
      if (event.sessionId !== session.id) return
      setEmbedState('unavailable')
      if (event.reason === 'bridge-unavailable') {
        setMode('thumbnail')
        setRelaunchAvailable(false)
        setNotice('桥接中断，已切回只读缩略图。连接恢复后可手动点「嵌入窗口」。')
        return
      }
      setNotice(
        '目标应用自行解除了窗口嵌入（Qoder 0.5.7 已知行为）。可点「重新嵌入」再试，或切回缩略图。'
      )
    })
    return off
  }, [session.id])

  // 浮层回退（目标应用仍以旧参数启动）：提示可以带新参数重启应用
  useEffect(() => {
    const off = window.awp.onEmbedHint((event) => {
      if (event.bridge && ['reconnecting', 'unavailable'].includes(event.bridge.status)) {
        // 即使异步确认框尚未关闭，也撤销断线前的嵌入请求。
        embedIntent.current++
        setEmbedding(false)
        setMode('thumbnail')
        setRelaunchAvailable(false)
        return
      }
      if (event.sessionId !== session.id || event.reason !== 'overlay-dcomp') return
      setRelaunchAvailable(true)
      setNotice(
        '当前接管的应用以旧参数运行，只能浮层嵌入，可能不稳定。可点「重启应用」让工作台带嵌入修复参数重新启动。'
      )
    })
    return off
  }, [session.id])

  const previewBounds = () => {
    const element = previewRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    return {
      sessionId: session.id,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      dpr: window.devicePixelRatio,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    }
  }

  // 只有显式点击才能创建 L3 绑定。观察器和重绘永远只发 embedUpdate。
  const startEmbed = async (): Promise<void> => {
    const payload = previewBounds()
    if (!payload || offline || embedding) return
    const intent = ++embedIntent.current
    setEmbedding(true)
    setNotice(null)
    try {
      const ok = await runConfirmed(() => intent === embedIntent.current
        ? window.awp.sessions.embedStart(payload)
        : Promise.resolve(false))
      if (intent !== embedIntent.current) return
      if (!ok) throw new Error('窗口嵌入失败，请稍后重试。')
      setMode('embed')
      setEmbedState('live')
    } catch (error) {
      if (intent !== embedIntent.current) return
      setMode('thumbnail')
      setNotice(String(error))
    } finally {
      if (intent === embedIntent.current) setEmbedding(false)
    }
  }

  const refreshPreview = (): void => {
    const payload = previewBounds()
    if (!payload) return
    if (mode === 'embed') {
      void window.awp.sessions
        .embedUpdate(payload)
        .then((ok) => setEmbedState(ok ? 'live' : 'unavailable'))
        .catch(() => setEmbedState('unavailable'))
    } else {
      void window.awp.sessions
        .thumbUpdate(payload)
        .then((ok) => setThumbState(ok ? 'live' : 'unavailable'))
        .catch(() => setThumbState('unavailable'))
    }
  }

  useEffect(() => {
    const element = previewRef.current
    if (!element) return undefined

    let disposed = false
    let frame = 0

    if (offline || embedding || mode !== 'thumbnail' || !visible || !running || !session.hwnd) {
      setThumbState('idle')
      void window.awp.sessions.thumbUnbind(session.id)
      return () => {
        disposed = true
      }
    }

    const send = (): void => {
      if (disposed) return
      frame = 0
      const rect = element.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      void window.awp.sessions
        .thumbUpdate({
          sessionId: session.id,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          dpr: window.devicePixelRatio,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight
        })
        .then((ok) => {
          if (!disposed) setThumbState(ok ? 'live' : 'unavailable')
        })
        .catch(() => {
          if (!disposed) setThumbState('unavailable')
        })
    }

    const schedule = (): void => {
      if (disposed || frame) return
      frame = requestAnimationFrame(send)
    }

    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)

    let mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    const onDprChange = (): void => {
      schedule()
      mql.removeEventListener('change', onDprChange)
      mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      mql.addEventListener('change', onDprChange)
    }
    mql.addEventListener('change', onDprChange)

    schedule()

    return () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      mql.removeEventListener('change', onDprChange)
      void window.awp.sessions.thumbUnbind(session.id)
    }
  }, [mode, session.id, session.hwnd, running, visible, offline, embedding])

  useEffect(() => {
    const element = previewRef.current
    if (!element) return undefined

    let disposed = false
    let frame = 0

    if (offline || mode !== 'embed' || !running || !session.hwnd) {
      setEmbedState('idle')
      void window.awp.sessions.embedDetach(session.id)
      return () => {
        disposed = true
      }
    }

    // 切到其它会话：只隐藏窗口，保留嵌入关系（detach 会把窗口还原成独立顶层窗口）
    if (!visible) {
      setEmbedState('idle')
      void window.awp.sessions.embedVisible(session.id, false)
      return () => {
        disposed = true
      }
    }

    const send = (): void => {
      if (disposed) return
      frame = 0
      const rect = element.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      void window.awp.sessions
        .embedUpdate({
          sessionId: session.id,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          dpr: window.devicePixelRatio,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight
        })
        .then((ok) => {
          if (disposed) return
          if (ok) {
            setEmbedState('live')
          } else {
            setEmbedState('unavailable')
            setNotice('窗口嵌入失败，可点「重新嵌入」重试，或切回缩略图。')
          }
        })
        .catch(() => {
          if (disposed) return
          setEmbedState('unavailable')
          setNotice('窗口嵌入失败，可点「重新嵌入」重试，或切回缩略图。')
        })
    }

    const schedule = (): void => {
      if (disposed || frame) return
      frame = requestAnimationFrame(send)
    }

    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    schedule()

    return () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      // 不在这里 detach：切换会话时由上面的 visible 分支隐藏窗口
    }
  }, [mode, session.id, session.hwnd, running, visible, offline])

  // 组件真正卸载（会话被移除）时才解除嵌入并还原目标窗口
  useEffect(() => {
    return () => {
      embedIntent.current++
      void window.awp.sessions.embedDetach(session.id)
    }
  }, [session.id])

  return (
    <div
      className="absolute inset-0 flex flex-col overflow-hidden bg-[var(--bg-app)] px-5 py-4"
      style={{ display: visible ? 'flex' : 'none' }}
    >
      <div className="flex h-full w-full min-h-0 flex-col">
        <div className="shrink-0 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center gap-2">
            <span className="grid size-9 place-items-center rounded-lg bg-gradient-to-br from-[var(--accent-violet)] to-[var(--accent)] text-[14px] font-bold text-white">
              {agent?.name.slice(0, 1).toUpperCase() ?? 'G'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-slate-200">
                {agent?.name ?? session.agentId}
              </div>
              <div className="truncate text-[11px] text-slate-500">
                {workspace?.path ?? session.cwd}
              </div>
            </div>
            <span className="flex items-center gap-1.5 text-[11.5px] text-slate-400">
              <StatusDot status={session.status} />
              {STATUS_LABEL[session.status]}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
            <span className="font-mono">PID {session.pid ?? '—'}</span>
            <span className="font-mono">
              HWND {session.hwnd ? `0x${session.hwnd.toString(16)}` : '—'}
            </span>
            <span className="min-w-0 truncate">{session.windowTitle ?? '等待窗口…'}</span>
            <span className="ml-auto flex gap-2">
              <button
                type="button"
                disabled={!running || !session.hwnd || offline || embedding}
                onClick={() => mode === 'embed' ? setMode('thumbnail') : void startEmbed()}
                className={cn(
                  'rounded-md px-2.5 py-1 transition-colors',
                  mode === 'embed'
                    ? 'bg-[var(--bg-fuchsia-soft)] text-fuchsia-200 hover:bg-[var(--bg-fuchsia-hover)]'
                    : running && session.hwnd
                      ? 'bg-[var(--bg-button)] text-slate-300 hover:bg-[var(--bg-button-hover)]'
                      : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                )}
              >
                {embedding ? '嵌入中…' : mode === 'embed' ? '缩略图模式' : '嵌入窗口'}
              </button>
              <button
                type="button"
                disabled={!running || !session.hwnd}
                onClick={refreshPreview}
                className={cn(
                  'rounded-md px-2.5 py-1 transition-colors',
                  running && session.hwnd
                    ? 'bg-[var(--bg-button)] text-slate-300 hover:bg-[var(--bg-button-hover)]'
                    : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                )}
                title="重新触发一次窗口重绘（黑屏时使用）"
              >
                重绘
              </button>
              <button
                type="button"
                disabled={!running}
                onClick={() => void focusWindow(session.id)}
                className={cn(
                  'rounded-md px-2.5 py-1 transition-colors',
                  running
                    ? 'bg-[var(--bg-primary)] text-white hover:bg-[var(--bg-primary-hover)]'
                    : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                )}
              >
                聚焦窗口
              </button>
              {running ? (
                <button
                  type="button"
                  onClick={() => void stopSession(session.id)}
                  className="rounded-md bg-[var(--bg-danger)] px-2.5 py-1 text-rose-300 hover:bg-[var(--bg-danger-hover)]"
                >
                  停止会话
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void restartSession(session.id, 100, 30)}
                  className="rounded-md bg-[var(--bg-success)] px-2.5 py-1 text-emerald-300 hover:bg-[var(--bg-success-hover)]"
                >
                  启动应用
                </button>
              )}
            </span>
          </div>
          {(offline || notice) && (
            <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-2.5 py-1.5 text-[11px] text-rose-200">
              <span className="min-w-0 flex-1">{offline ? bridgeStatus.message : notice}</span>
              {relaunchAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null)
                    setRelaunchAvailable(false)
                    void relaunchSession(session.id)
                  }}
                  className="shrink-0 rounded bg-[var(--bg-primary)] px-1.5 py-0.5 text-white hover:bg-[var(--bg-primary-hover)]"
                >
                  重启应用
                </button>
              )}
              {mode === 'embed' && (
                <button
                  type="button"
                  disabled={offline || embedding}
                  onClick={() => void startEmbed()}
                  className="shrink-0 rounded bg-[var(--bg-danger)] px-1.5 py-0.5 text-rose-200 hover:bg-[var(--bg-danger-hover)]"
                >
                  重新嵌入
                </button>
              )}
              {mode === 'embed' && <button
                type="button"
                onClick={() => {
                  setNotice(null)
                  setMode('thumbnail')
                }}
                className="shrink-0 rounded bg-[var(--bg-button)] px-1.5 py-0.5 text-slate-300 hover:bg-[var(--bg-button-hover)]"
              >
                切回缩略图
              </button>}
              {!offline && <button
                type="button"
                onClick={() => setNotice(null)}
                className="shrink-0 text-rose-400 hover:text-rose-200"
              >
                ✕
              </button>}
            </div>
          )}
        </div>

        <div className="mt-3 flex shrink-0 items-center justify-between text-[10.5px] text-slate-600">
          <span>
            {mode === 'embed'
              ? '窗口嵌入 · 可直接操作（实验）'
              : '窗口预览 · 只读（DWM 缩略图）'}
          </span>
          <span
            className={cn(
              'rounded px-1.5 py-0.5',
              (mode === 'embed' ? embedState : thumbState) === 'live'
                ? 'bg-[var(--bg-success)] text-emerald-300'
                : (mode === 'embed' ? embedState : thumbState) === 'unavailable'
                  ? 'bg-[var(--bg-danger)] text-rose-300'
                  : 'bg-[var(--bg-button)] text-slate-500'
            )}
          >
            {mode === 'embed'
              ? embedState === 'live'
                ? 'EMBED'
                : embedState === 'unavailable'
                  ? '嵌入失败'
                  : running
                    ? '嵌入中…'
                    : '未运行'
              : thumbState === 'live'
                ? 'LIVE'
                : thumbState === 'unavailable'
                  ? '预览不可用'
                  : running
                    ? '等待窗口…'
                    : '未运行'}
          </span>
        </div>

        <div
          ref={previewRef}
          className="relative mt-2 min-h-[160px] flex-1 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-viewer)]"
        >
          {(!running || !session.hwnd) && (
            <div className="grid h-full w-full place-items-center px-6 text-center">
              <div>
                <div className="text-[12.5px] text-slate-400">
                  {running ? '等待 GUI 窗口出现…' : 'GUI 应用未运行'}
                </div>
                <div className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                  {running
                    ? '应用启动后会自动发现主窗口并绑定缩略图'
                    : '点击「启动应用」后开始监护'}
                </div>
              </div>
            </div>
          )}
          {running &&
            session.hwnd &&
            (mode === 'embed' ? embedState !== 'live' : thumbState !== 'live') && (
              <div className="grid h-full w-full place-items-center text-[11.5px] text-slate-600">
                {mode === 'embed'
                  ? embedState === 'unavailable'
                    ? '嵌入失败，已回退缩略图'
                    : '正在把 GUI 窗口嵌入项目…'
                  : thumbState === 'unavailable'
                    ? 'DWM 缩略图不可用'
                    : '正在绑定窗口预览…'}
              </div>
            )}
        </div>
      </div>
    </div>
  )
}
