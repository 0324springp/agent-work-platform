import { useEffect, useRef, useState } from 'react'
import type { SessionRecord } from '@awp/core'
import { cn } from '@awp/ui'
import { findAgent, runConfirmed, useApp } from '../store'
import { STATUS_LABEL, StatusDot } from './StatusDot'

type EmbedState = 'idle' | 'live' | 'unavailable'
type PaneMode = 'panel' | 'embed'

export function WindowPane({ session, visible }: { session: SessionRecord; visible: boolean }) {
  const { agents, stopSession, restartSession, relaunchSession, focusWindow } = useApp()
  const agent = findAgent(agents, session.agentId)
  const running = session.status === 'running'
  const previewRef = useRef<HTMLDivElement>(null)
  const [embedState, setEmbedState] = useState<EmbedState>('idle')
  // 默认永远为简洁控制面板：不自动做缩略图、不自动嵌入，只有用户点击「嵌入到本窗口」才进入嵌入画页。
  const [mode, setMode] = useState<PaneMode>('panel')
  const [notice, setNotice] = useState<string | null>(null)
  const [relaunchAvailable, setRelaunchAvailable] = useState(false)
  const bridgeStatus = useApp((state) => state.bridgeStatus)
  const offline = bridgeStatus?.status === 'reconnecting' || bridgeStatus?.status === 'unavailable'
  const embedIntent = useRef(0)
  const [embedding, setEmbedding] = useState(false)

  const pathDisplay =
    agent?.resolvedPath ??
    agent?.msixTarget?.aumid ??
    session.cwd

  useEffect(() => {
    const off = window.awp.onEmbedLost((event) => {
      if (event.sessionId !== session.id) return
      setEmbedState('unavailable')
      setMode('panel')
      if (event.reason === 'bridge-unavailable') {
        setRelaunchAvailable(false)
        setNotice('桥接中断，已退出嵌入并返回控制面板。连接恢复后可手动重新嵌入。')
        return
      }
      setNotice('目标应用自行解除了窗口嵌入。已返回控制面板，可稍后重新嵌入或直接操作外部窗口。')
    })
    return off
  }, [session.id])

  useEffect(() => {
    const off = window.awp.onEmbedHint((event) => {
      if (event.bridge && ['reconnecting', 'unavailable'].includes(event.bridge.status)) {
        embedIntent.current++
        setEmbedding(false)
        setMode('panel')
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

  // 只有显式点击「嵌入到本窗口」才能创建 L3 绑定。
  const startEmbed = async (): Promise<void> => {
    if (!running || !session.hwnd || offline || embedding) return
    const intent = ++embedIntent.current
    setEmbedding(true)
    setNotice(null)
    setMode('embed')
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const payload = previewBounds()
      if (!payload) throw new Error('嵌入画页尚未完成布局，请稍后重试。')
      const ok = await runConfirmed(() =>
        intent === embedIntent.current
          ? window.awp.sessions.embedStart(payload)
          : Promise.resolve(false)
      )
      if (intent !== embedIntent.current) return
      if (!ok) throw new Error('窗口嵌入失败，请稍后重试。')
      setEmbedState('live')
    } catch (error) {
      if (intent !== embedIntent.current) return
      setMode('panel')
      setEmbedState('unavailable')
      setNotice(String(error))
    } finally {
      if (intent === embedIntent.current) setEmbedding(false)
    }
  }

  const exitEmbed = (): void => {
    embedIntent.current++
    setEmbedding(false)
    setMode('panel')
    setEmbedState('idle')
    setNotice(null)
    void window.awp.sessions.embedDetach(session.id)
  }

  // 工具停止或外部进程退出时，自动退出嵌入画页并返回控制面板
  useEffect(() => {
    if (mode === 'embed' && !running) {
      embedIntent.current++
      setEmbedding(false)
      setMode('panel')
      setEmbedState('idle')
      setNotice(null)
      void window.awp.sessions.embedDetach(session.id)
    }
  }, [mode, running, session.id])

  const refreshEmbed = (): void => {
    const payload = previewBounds()
    if (!payload || mode !== 'embed') return
    void window.awp.sessions
      .embedUpdate(payload)
      .then((ok) => setEmbedState(ok ? 'live' : 'unavailable'))
      .catch(() => setEmbedState('unavailable'))
  }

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

    // 切到其它 Tab 或切回「项目」板块：只隐藏窗口，保留嵌入关系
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
            setNotice('窗口嵌入失败，可点「重新嵌入」重试，或退出嵌入回到控制面板。')
          }
        })
        .catch(() => {
          if (disposed) return
          setEmbedState('unavailable')
          setNotice('窗口嵌入失败，可点「重新嵌入」重试，或退出嵌入回到控制面板。')
        })
    }

    const schedule = (event?: Event): void => {
      if (disposed || frame) return
      // 只响应包含嵌入容器本身的滚动事件，忽略设置页 / 弹窗等无关区域的滚动
      if (
        event?.type === 'scroll' &&
        event.target instanceof Node &&
        event.target !== document &&
        !event.target.contains(element)
      ) {
        return
      }
      frame = requestAnimationFrame(send)
    }

    const observer = new ResizeObserver(() => schedule())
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
    }
  }, [mode, session.id, session.hwnd, running, visible, offline])

  useEffect(() => {
    return () => {
      embedIntent.current++
      void window.awp.sessions.embedDetach(session.id)
    }
  }, [session.id])

  // 默认模式：简洁控制面板 Tab（不做缩略图、不自动嵌入）
  if (mode !== 'embed') {
    return (
      <div
        className="absolute inset-0 flex flex-col items-center justify-center overflow-y-auto bg-[var(--bg-app)] px-6 py-8"
        style={{ display: visible ? 'flex' : 'none' }}
      >
        <div className="w-full max-w-[680px] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] p-6 shadow-xl">
          <div className="flex items-start gap-3.5">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[var(--accent-violet)] to-[var(--accent)] text-[18px] font-bold text-white">
              {agent?.name.slice(0, 1).toUpperCase() ?? 'G'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-[16px] font-semibold text-slate-100">
                  {agent?.name ?? session.agentId}
                </h3>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px]',
                    agent?.msix
                      ? 'bg-[var(--bg-fuchsia-soft)] text-fuchsia-200'
                      : 'bg-[var(--bg-chip)] text-slate-400'
                  )}
                >
                  {agent?.msix ? 'GUI·MSIX' : 'GUI'}
                </span>
                <span className="rounded-full bg-[var(--bg-chip)] px-2 py-0.5 text-[10.5px] text-slate-400">
                  独立工具 · 无关联项目
                </span>
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-slate-500">
                {pathDisplay}
              </div>
            </div>
            <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-slate-400">
              <StatusDot status={session.status} />
              {STATUS_LABEL[session.status]}
            </span>
          </div>

          <div className="mt-5 grid grid-cols-3 gap-2.5">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
              <div className="text-[10.5px] text-slate-500">进程 PID</div>
              <div className="mt-1 truncate font-mono text-[12px] text-slate-100">
                {session.pid ?? '—'}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
              <div className="text-[10.5px] text-slate-500">窗口句柄 HWND</div>
              <div className="mt-1 truncate font-mono text-[12px] text-slate-100">
                {session.hwnd ? `0x${session.hwnd.toString(16)}` : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
              <div className="text-[10.5px] text-slate-500">当前模式</div>
              <div className="mt-1 truncate text-[12px] text-slate-100">
                {running ? '外部独立窗口' : '未启动'}
              </div>
            </div>
          </div>

          {session.windowTitle && (
            <div className="mt-3 truncate text-[11.5px] text-slate-500" title={session.windowTitle}>
              窗口标题：<span className="text-slate-300">{session.windowTitle}</span>
            </div>
          )}

          <div className="mt-4 rounded-lg border border-dashed border-[var(--border-accent)] bg-[var(--bg-accent-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-slate-200">
            {running
              ? '软件已在外部独立窗口运行（不做缩略图、不自动嵌入）。如需在本工作台内操作，请点击下方「嵌入到本窗口」。'
              : '点击「启动工具」将直接拉起外部软件并在此监控状态，不会自动做缩略图或嵌入窗口。'}
          </div>

          {(offline || notice) && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3 py-2 text-[11.5px] text-rose-200">
              <span className="min-w-0 flex-1">{offline ? bridgeStatus.message : notice}</span>
              {relaunchAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null)
                    setRelaunchAvailable(false)
                    void relaunchSession(session.id)
                  }}
                  className="shrink-0 rounded bg-[var(--bg-primary)] px-2 py-0.5 text-white hover:bg-[var(--bg-primary-hover)]"
                >
                  重启应用
                </button>
              )}
              {!offline && (
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="shrink-0 text-rose-400 hover:text-rose-200"
                >
                  ✕
                </button>
              )}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            {running ? (
              <>
                <button
                  type="button"
                  onClick={() => void focusWindow(session.id)}
                  className="rounded-lg bg-[var(--bg-primary)] px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--bg-primary-hover)]"
                >
                  聚焦外部窗口
                </button>
                <button
                  type="button"
                  disabled={!session.hwnd || offline || embedding}
                  onClick={() => void startEmbed()}
                  className={cn(
                    'rounded-lg px-3.5 py-1.5 text-[12px] font-medium transition-colors',
                    session.hwnd && !offline && !embedding
                      ? 'bg-[var(--bg-fuchsia-soft)] text-fuchsia-200 hover:bg-[var(--bg-fuchsia-hover)]'
                      : 'cursor-not-allowed bg-[var(--bg-button)] text-slate-600'
                  )}
                >
                  {embedding ? '正在嵌入…' : '嵌入到本窗口（实验）'}
                </button>
                <button
                  type="button"
                  onClick={() => void stopSession(session.id)}
                  className="ml-auto rounded-lg bg-[var(--bg-danger)] px-3.5 py-1.5 text-[12px] font-medium text-rose-300 transition-colors hover:bg-[var(--bg-danger-hover)]"
                >
                  停止工具
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void restartSession(session.id, 100, 30)}
                  className="rounded-lg bg-[var(--bg-success)] px-3.5 py-1.5 text-[12px] font-medium text-emerald-300 transition-colors hover:bg-[var(--bg-success-hover)]"
                >
                  启动工具
                </button>
                <button
                  type="button"
                  disabled
                  className="cursor-not-allowed rounded-lg bg-[var(--bg-button)] px-3.5 py-1.5 text-[12px] text-slate-600"
                >
                  嵌入到本窗口（请先启动）
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  // 嵌入画页：顶部收窄为紧凑工具条，最大化面积留给目标窗口
  return (
    <div
      className="absolute inset-0 flex flex-col overflow-hidden bg-[var(--bg-app)] p-3 gap-2"
      style={{ display: visible ? 'flex' : 'none' }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] px-3 py-2 text-[11.5px]">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-[var(--accent-violet)] to-[var(--accent)] text-[11px] font-bold text-white">
          {agent?.name.slice(0, 1).toUpperCase() ?? 'G'}
        </span>
        <span className="font-semibold text-slate-100">{agent?.name ?? session.agentId}</span>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px]',
            embedState === 'live'
              ? 'bg-[var(--bg-success)] text-emerald-300'
              : embedState === 'unavailable'
                ? 'bg-[var(--bg-danger)] text-rose-300'
                : 'bg-[var(--bg-button)] text-slate-400'
          )}
        >
          <StatusDot status={session.status} />
          {embedState === 'live' ? 'EMBED' : embedState === 'unavailable' ? '嵌入失败' : '嵌入中…'}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500">PID {session.pid ?? '—'}</span>
        <span className="font-mono text-[10.5px] text-slate-500">
          HWND {session.hwnd ? `0x${session.hwnd.toString(16)}` : '—'}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            disabled={!running || !session.hwnd}
            onClick={refreshEmbed}
            className="rounded-md bg-[var(--bg-button)] px-2.5 py-1 text-slate-300 transition-colors hover:bg-[var(--bg-button-hover)] disabled:cursor-not-allowed disabled:text-slate-600"
            title="重新触发一次窗口重绘"
          >
            重绘
          </button>
          <button
            type="button"
            onClick={exitEmbed}
            className="rounded-md bg-[var(--bg-fuchsia-soft)] px-2.5 py-1 text-fuchsia-200 transition-colors hover:bg-[var(--bg-fuchsia-hover)]"
          >
            退出嵌入
          </button>
          <button
            type="button"
            onClick={() => void stopSession(session.id)}
            className="rounded-md bg-[var(--bg-danger)] px-2.5 py-1 text-rose-300 transition-colors hover:bg-[var(--bg-danger-hover)]"
          >
            停止工具
          </button>
        </div>
      </div>

      {(offline || notice) && (
        <div className="flex shrink-0 items-center gap-2 rounded-lg border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3 py-1.5 text-[11px] text-rose-200">
          <span className="min-w-0 flex-1">{offline ? bridgeStatus.message : notice}</span>
          {relaunchAvailable && (
            <button
              type="button"
              onClick={() => {
                setNotice(null)
                setRelaunchAvailable(false)
                void relaunchSession(session.id)
              }}
              className="shrink-0 rounded bg-[var(--bg-primary)] px-2 py-0.5 text-white hover:bg-[var(--bg-primary-hover)]"
            >
              重启应用
            </button>
          )}
          <button
            type="button"
            disabled={offline || embedding}
            onClick={() => void startEmbed()}
            className="shrink-0 rounded bg-[var(--bg-danger)] px-2 py-0.5 text-rose-200 hover:bg-[var(--bg-danger-hover)]"
          >
            重新嵌入
          </button>
          {!offline && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 text-rose-400 hover:text-rose-200"
            >
              ✕
            </button>
          )}
        </div>
      )}

      <div
        ref={previewRef}
        className="relative min-h-[200px] flex-1 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-viewer)]"
      >
        {embedState !== 'live' && (
          <div className="grid h-full w-full place-items-center px-6 text-center text-[12px] text-slate-500">
            <div>
              <div>{embedState === 'unavailable' ? '嵌入失败' : '正在将 GUI 窗口嵌入本画页…'}</div>
              <button
                type="button"
                onClick={exitEmbed}
                className="mt-3 rounded-md bg-[var(--bg-button)] px-3 py-1 text-[11.5px] text-slate-300 hover:bg-[var(--bg-button-hover)]"
              >
                退出嵌入并返回控制面板
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
