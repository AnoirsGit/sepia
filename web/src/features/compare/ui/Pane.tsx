import { useEffect, useRef, type ReactNode } from 'react'
import { useElementSize } from '@/shared/lib/useElementSize'
import type { Size } from '@/shared/lib/zoom'
import { swipeDirection } from '../lib/keys'

interface Props {
  className?: string
  /** Рисует содержимое, зная размер области. */
  children: (box: Size) => ReactNode
  onPan: (dx: number, dy: number, box: Size) => void
  onZoom: (factor: number, anchor: { x: number; y: number }, box: Size) => void
  onToggleZoom: (box: Size) => void
  /** Смахивание пальцем в «по размеру» — соседний файл. */
  onSwipe?: (dir: 1 | -1) => void
  atFit: boolean
  label?: string
  /** Сообщает размер области: окно показывает по нему «100%» и считает «по размеру». */
  onBox?: (b: Size) => void
}

/**
 * Область с жестами: перетаскивание — сдвиг, колесо и щипок — масштаб, двойной клик — «по размеру»/«100%».
 * Жесты общие для мыши, пальца и пера (Pointer Events).
 */
export function Pane({ className = '', children, onPan, onZoom, onToggleZoom, onSwipe, atFit, label, onBox }: Props) {
  const [ref, box] = useElementSize<HTMLDivElement>()
  useEffect(() => { onBox?.(box) }, [box, onBox])
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef({ startX: 0, startY: 0, maxPointers: 0, touch: false })
  const latest = useRef({ box, onZoom })
  latest.current = { box, onZoom }

  // Колесо — через нативный слушатель: у React он пассивный, и страница прокручивалась бы вместе с масштабом.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const anchor = { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }
      latest.current.onZoom(Math.exp(-e.deltaY * 0.0015), anchor, latest.current.box)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ref])

  const dist = () => {
    const [a, b] = [...pointers.current.values()]
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  }

  return (
    <div
      ref={ref} role="img" aria-label={label}
      className={`relative touch-none select-none overflow-hidden bg-stage ${atFit ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'} ${className}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointers.current.size === 1) gesture.current = { startX: e.clientX, startY: e.clientY, maxPointers: 1, touch: e.pointerType === 'touch' }
        else gesture.current.maxPointers = pointers.current.size
      }}
      onPointerMove={(e) => {
        const prev = pointers.current.get(e.pointerId)
        if (!prev) return
        const before = dist()
        const next = { x: e.clientX, y: e.clientY }
        if (pointers.current.size === 2) {
          // щипок: масштаб по изменению расстояния, центр — между пальцами
          const [other] = [...pointers.current.entries()].filter(([id]) => id !== e.pointerId).map(([, p]) => p)
          pointers.current.set(e.pointerId, next)
          const after = dist()
          if (before > 0 && after > 0 && other) {
            const r = e.currentTarget.getBoundingClientRect()
            onZoom(after / before, { x: (next.x + other.x) / 2 - r.left - r.width / 2, y: (next.y + other.y) / 2 - r.top - r.height / 2 }, box)
          }
        } else {
          pointers.current.set(e.pointerId, next)
          onPan(next.x - prev.x, next.y - prev.y, box)
        }
      }}
      onPointerUp={(e) => {
        const g = gesture.current
        if (pointers.current.size === 1 && g.maxPointers === 1 && g.touch && atFit && onSwipe) {
          const dir = swipeDirection(e.clientX - g.startX, e.clientY - g.startY)
          if (dir) onSwipe(dir)
        }
        pointers.current.delete(e.pointerId)
      }}
      onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
      onDoubleClick={() => onToggleZoom(box)}
    >
      {box.w > 0 && children(box)}
    </div>
  )
}
