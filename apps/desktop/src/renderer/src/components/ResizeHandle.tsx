import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

/**
 * 三栏布局里的垂直分隔条。鼠标落在细线附近即可按住左右拖拽，
 * onResize 每次报告相对上一次移动的像素增量，由父级做累加与边界约束。
 */
export function ResizeHandle({
  onResize,
  label
}: {
  onResize: (deltaX: number) => void
  label: string
}) {
  const lastX = useRef(0)
  const dragging = useRef(false)
  const [active, setActive] = useState(false)

  // 拖拽中若组件被卸载（例如切换视图），兜底恢复全局光标/选择样式
  useEffect(
    () => () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    },
    []
  )

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    lastX.current = event.clientX
    dragging.current = true
    setActive(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging.current) return
    const delta = event.clientX - lastX.current
    lastX.current = event.clientX
    if (delta !== 0) onResize(delta)
  }

  const stop = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging.current) return
    dragging.current = false
    setActive(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title="按住拖拽调整宽度"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      className="group relative z-10 w-2.5 shrink-0 cursor-col-resize bg-transparent"
    >
      <span
        className={`pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-all ${
          active ? 'w-0.5 bg-[var(--accent)]' : 'bg-[var(--border-default)] group-hover:w-0.5 group-hover:bg-[var(--accent)]'
        }`}
      />
    </div>
  )
}
