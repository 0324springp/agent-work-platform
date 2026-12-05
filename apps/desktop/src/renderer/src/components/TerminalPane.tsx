import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import type { SessionRecord, TerminalPrefs } from '@awp/core'
import { useApp } from '../store'
import { terminalTheme } from '../theme'
import { terminalSizes } from '../terminal-sizes'

interface Props {
  session: SessionRecord
  visible: boolean
}

/** 去掉残留的 ANSI 序列（快照理论上已是纯文本，这里只做兜底） */
const ANSI = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g

/**
 * 把快照当作「屏幕网格」回放：每一行都用绝对光标定位写进去。
 * 这样即使当前终端宽度和录制时不同，也不会因为折行把后面的行整体推下去。
 * 行数超出可视区时只取最后几行（也就是当时的屏幕内容）。
 */
function replayScreenDump(term: Terminal, text: string): void {
  const rows = term.rows
  const cols = term.cols
  const lines = text.replace(ANSI, '').split('\n')
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.length === 0) return

  const start = Math.max(0, lines.length - rows)
  const visible = lines.slice(start, start + rows)

  let out = '\x1b[0m\x1b[2J\x1b[H'
  for (let i = 0; i < visible.length; i += 1) {
    const line = visible[i].replace(/\u00a0/g, ' ').replace(/\s+$/, '')
    if (!line) continue
    out += `\x1b[${i + 1};1H${line.slice(0, cols)}`
  }
  out += '\x1b[0m'
  term.write(out)
}

/** 选中的字体放最前，其余作为回退；末尾挂 CJK 字体，避免中文落到衬线体 */
function buildFontStack(prefs: TerminalPrefs): string {
  const families = [
    prefs.fontFamily,
    'JetBrains Mono Variable',
    'Cascadia Code Variable',
    'Consolas',
    'Microsoft YaHei UI',
    'monospace'
  ]
  return [...new Set(families)]
    .map((family) => (family.includes(' ') ? `"${family}"` : family))
    .join(', ')
}

export function TerminalPane({ session, visible }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  const prefs = useApp((state) => state.terminalPrefs)
  const setTerminalPrefs = useApp((state) => state.setTerminalPrefs)
  const resolvedTheme = useApp((state) => state.resolvedTheme)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const themeRef = useRef(resolvedTheme)
  themeRef.current = resolvedTheme

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined

    const current = prefsRef.current
    const term = new Terminal({
      fontFamily: buildFontStack(current),
      fontSize: current.fontSize,
      fontWeight: String(current.fontWeight) as Terminal['options']['fontWeight'],
      lineHeight: current.lineHeight,
      letterSpacing: 0,
      theme: terminalTheme(themeRef.current),
      cursorBlink: current.cursorBlink,
      cursorStyle: 'bar',
      scrollback: 20000,
      allowTransparency: true
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)

    // 默认走 DOM 渲染：WebGL 纹理图集在部分显卡 / 缩放比下会把字形画歪、出现重叠色块。
    // 需要时可用 localStorage.awp.webgl = '1' 重新打开。
    if (window.localStorage.getItem('awp.webgl') === '1') {
      try {
        const webgl = new WebglAddon()
        webgl.onContextLoss(() => webgl.dispose())
        term.loadAddon(webgl)
      } catch {
        /* 回落到 DOM 渲染 */
      }
    }

    termRef.current = term
    fitRef.current = fit

    let alive = true
    let ready = false
    // 只有真正跑着进程时才采集快照：已结束会话的屏幕是「回放出来的」，
    // 再存一次只会在 resize 重排后把好数据覆盖成乱码
    let live = session.status === 'running'
    const pending: string[] = []
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    let lastSaved = ''
    let suppressUntil = 0

    const fitNow = (): boolean => {
      if (!host.clientWidth || !host.clientHeight) return false
      // 先按旧尺寸存一份文本：xterm 在 resize 时会重排整屏，TUI 的绝对定位
      // 内容会被揉成一团，那份快照就废了
      if (live) saveTranscript(true)
      try {
        fit.fit()
      } catch {
        return false
      }
      // TUI 还在旧尺寸下画屏，等它重绘后再采集
      suppressUntil = Date.now() + 4000
      return true
    }

    const resizePty = (): void => {
      terminalSizes.set(session.id, { cols: term.cols, rows: term.rows })
      void window.awp.pty.resize({ sessionId: session.id, cols: term.cols, rows: term.rows })
    }

    /** 把当前屏幕落成纯文本，供重新打开 / 尺寸变化后的回放使用 */
    const saveTranscript = (force = false): void => {
      if (!alive) return
      if (!live) return
      if (!force && Date.now() < suppressUntil) return
      try {
        const buffer = term.buffer.active
        const from = Math.max(0, buffer.length - 1500)
        const lines: string[] = []
        for (let i = from; i < buffer.length; i += 1) {
          lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        }
        const text = lines.join('\n').trimEnd()
        if (!text || text === lastSaved) return
        lastSaved = text
        void window.awp.sessions.saveTranscript({
          sessionId: session.id,
          text,
          cols: term.cols,
          rows: term.rows
        })
      } catch {
        /* 快照失败不影响使用 */
      }
    }

    const scheduleSave = (): void => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(saveTranscript, 2500)
    }

    // TUI 静止时不会有输出，定期补一次快照，保证强杀/崩溃后也有文本可回放
    const snapshotTimer = setInterval(() => {
      if (ready) saveTranscript()
    }, 5000)
    const onBeforeUnload = (): void => saveTranscript(true)
    window.addEventListener('beforeunload', onBeforeUnload)

    const offData = window.awp.onPtyData((event) => {
      if (event.sessionId !== session.id) return
      if (!ready) {
        pending.push(event.data)
        return
      }
      term.write(event.data)
      scheduleSave()
    })

    const offExit = window.awp.onPtyExit((event) => {
      if (event.sessionId !== session.id) return
      term.writeln(`\r\n\x1b[90m[进程已退出，code=${event.exitCode}]\x1b[0m`)
      // 退出瞬间的屏幕最真实，先存再关掉自动采集
      saveTranscript(true)
      live = false
    })

    const dataSub = term.onData((data) => {
      // xterm 会自动应答 OSC 4 调色板查询，但连续 16 条以 ST 结尾的回复在
      // ConPTY 上容易被 TUI 的输入解析器拆散、误当成键入内容（表现为输入框里
      // 出现 rgb:xxxx/yyyy/zzzz 之类的乱码）。这里丢弃这批调色板回复，让 TUI
      // 使用自身的默认调色板；前景/背景等单条查询回复仍然保留。
      if (/^\x1b\]4;/.test(data)) return
      void window.awp.pty.write({ sessionId: session.id, data })
    })

    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    const observer = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (fitNow()) resizePty()
      }, 80)
    })
    observer.observe(host)

    // Ctrl + 滚轮缩放字号
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const base = prefsRef.current.fontSize
      const next = Math.min(28, Math.max(10, base + (event.deltaY < 0 ? 1 : -1)))
      if (next !== base) void setTerminalPrefs({ fontSize: next })
    }
    host.addEventListener('wheel', onWheel, { passive: false })

    /** 运行中的 TUI 不会主动重绘，抖一下尺寸逼它重画当前屏幕 */
    const forceRepaint = (): void => {
      const cols = term.cols
      const rows = term.rows
      void window.awp.pty.resize({ sessionId: session.id, cols: Math.max(20, cols - 1), rows })
      setTimeout(() => {
        void window.awp.pty.resize({ sessionId: session.id, cols, rows })
      }, 150)
    }

    requestAnimationFrame(() => {
      fitNow()

      void window.awp.sessions
        .scrollback(session.id)
        .then((snapshot) => {
          if (!alive) return false
          // 尺寸一致时原始字节流能完美还原 TUI（切标签/重开标签的场景）；
          // 尺寸不一致就只能回放纯文本，否则绝对光标定位全部错位、叠字。
          const sameGeometry =
            snapshot.cols !== null &&
            Math.abs(snapshot.cols - term.cols) <= 1 &&
            snapshot.rows !== null &&
            Math.abs(snapshot.rows - term.rows) <= 1

          if (session.status === 'running' && sameGeometry && snapshot.raw) {
            term.write(snapshot.raw)
            return true
          }
          if (snapshot.transcript && snapshot.transcript.trim()) {
            replayScreenDump(term, snapshot.transcript)
            return false
          }
          if (snapshot.raw) term.write(snapshot.raw)
          return false
        })
        .catch(() => false)
        .then((replayedRaw) => {
          if (!alive) return
          ready = true
          for (const chunk of pending) term.write(chunk)
          pending.length = 0
          if (replayedRaw) return

          if (session.status === 'idle' || session.status === 'running') {
            void window.awp.sessions
              .start({ sessionId: session.id, cols: term.cols, rows: term.rows })
              .then(() => {
                live = true
                if (session.status === 'running') setTimeout(forceRepaint, 300)
              })
              .catch((error: unknown) => {
                term.writeln(`\r\n\x1b[31m启动失败：${String(error)}\x1b[0m`)
              })
          }
        })

      term.focus()
    })

    return () => {
      alive = false
      if (saveTimer) clearTimeout(saveTimer)
      if (resizeTimer) clearTimeout(resizeTimer)
      clearInterval(snapshotTimer)
      window.removeEventListener('beforeunload', onBeforeUnload)
      saveTranscript(true)
      host.removeEventListener('wheel', onWheel)
      observer.disconnect()
      dataSub.dispose()
      offData()
      offExit()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [session.id, setTerminalPrefs])

  // 字体是异步加载的，加载完成前 xterm 量到的是回退字体的字宽 → 重测一次
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    void document.fonts.ready.then(() => {
      term.options.fontFamily = buildFontStack(prefsRef.current)
      term.refresh(0, Math.max(0, term.rows - 1))
      const host = hostRef.current
      if (!host || !host.clientWidth) return
      try {
        fit.fit()
        void window.awp.pty.resize({ sessionId: session.id, cols: term.cols, rows: term.rows })
      } catch {
        /* 隐藏态 */
      }
    })
  }, [session.id])

  // 外观设置变化时实时应用，不重建终端
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    term.options.theme = terminalTheme(resolvedTheme)
    term.options.fontFamily = buildFontStack(prefs)
    term.options.fontSize = prefs.fontSize
    term.options.fontWeight = String(prefs.fontWeight) as Terminal['options']['fontWeight']
    term.options.lineHeight = prefs.lineHeight
    term.options.cursorBlink = prefs.cursorBlink

    const host = hostRef.current
    if (!host || !host.clientWidth) return
    requestAnimationFrame(() => {
      try {
        fit.fit()
      } catch {
        return
      }
      void window.awp.pty.resize({ sessionId: session.id, cols: term.cols, rows: term.rows })
    })
  }, [prefs, resolvedTheme, session.id])

  useEffect(() => {
    if (!visible) return
    const host = hostRef.current
    const term = termRef.current
    const fit = fitRef.current
    if (!host || !term || !fit) return
    requestAnimationFrame(() => {
      if (!host.clientWidth) return
      try {
        fit.fit()
        void window.awp.pty.resize({ sessionId: session.id, cols: term.cols, rows: term.rows })
      } catch {
        /* 忽略隐藏态下的尺寸计算 */
      }
      term.focus()
    })
  }, [visible, session.id])

  return (
    <div
      className="absolute inset-0 bg-[var(--bg-app)] px-3 py-2"
      style={{ display: visible ? 'block' : 'none' }}
    >
      <div ref={hostRef} className="h-full w-full" />
    </div>
  )
}
