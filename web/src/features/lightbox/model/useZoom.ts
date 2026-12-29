import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useElementSize } from '@/shared/lib/useElementSize'
import { FIT, panBy, percentOf, type Size as Box, type View } from '@/shared/lib/zoom'
import { frameOf, full, isClose, isFit, scale, seenOf, toggle } from '../lib/frame'
import type { Size } from '../lib/stepInfo'

/** Шаг кнопок и клавиш «+» и «−» — тот же, что в окне сравнения. */
export const STEP = 1.25

/**
 * Приближение в просмотре. Масштаб считается от «вписать», поэтому у вариантов одного файла место и крупность на экране
 * совпадают, даже если один вчетверо больше другого: так и сравнивают резкость. `file` — номер файла: другой файл
 * начинается с «вписать». `still` — это картинка: у видео свой плеер, его не приближаем.
 */
export function useZoom({ size, still, file, biggest }: { size: Size | null; still: boolean; file: number; biggest: number }) {
  const [outer, all] = useElementSize<HTMLDivElement>()
  const [room, box] = useElementSize<HTMLDivElement>()
  const [kept, setKept] = useState<{ file: number; view: View }>({ file, view: FIT })
  // Прямо при отрисовке, а не эффектом: иначе новый файл на миг показался бы в масштабе прежнего.
  if (kept.file !== file) setKept({ file, view: FIT })
  // «100%» — точка картинки в точку экрана. На плотном экране их несколько на пиксель браузера: делим сразу, дальше
  // математика общая.
  const density = window.devicePixelRatio || 1
  const content = useMemo<Box | null>(() => (size ? { w: size.width / density, h: size.height / density } : null), [size?.width, size?.height, density])
  const can = still && !!content
  const view = can && kept.file === file ? kept.view : FIT

  // Колесо и пальцы шлют события чаще, чем React рисует: считаем от последнего, а не от нарисованного.
  const now = useRef({ box, content })
  now.current = { box, content: can ? content : null }
  const change = useCallback((f: (v: View, box: Box, content: Box) => View) => {
    const { box, content } = now.current
    if (content && box.w) setKept((k) => ({ file: k.file, view: f(k.view, box, content) }))
  }, [])

  /** Точка экрана → от середины места под картинку; без точки — сама середина. */
  const from = useCallback((p?: { x: number; y: number }) => {
    const r = room.current?.getBoundingClientRect()
    return p && r ? { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 } : { x: 0, y: 0 }
  }, [room])

  const act = useMemo(() => ({
    by: (factor: number, at?: { x: number; y: number }) => { const p = from(at); change((v, b, c) => scale(v, factor, p, b, c)) },
    pan: (dx: number, dy: number) => change((v, b, c) => panBy(v, dx, dy, b, c)),
    toggle: (at: { x: number; y: number }) => { const p = from(at); change((v, b, c) => toggle(v, p, b, c)) },
    fit: () => change(() => FIT),
    full: () => change(full),
  }), [change, from])

  // Колесо — через нативный слушатель: у React он пассивный, и страница прокручивалась бы вместе с масштабом.
  useEffect(() => {
    const el = outer.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!now.current.content) return
      e.preventDefault()
      // Щипок на трекпаде приходит колесом с Ctrl и крошечными шагами; колесо мыши с Ctrl — большими, их придерживаем.
      const step = e.ctrlKey ? Math.max(-25, Math.min(25, e.deltaY)) * 0.01 : e.deltaY * 0.0015
      act.by(Math.exp(-step), { x: e.clientX, y: e.clientY })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [outer, act])

  const frame = frameOf(view, box, content, density)
  return {
    outer, room, ...act,
    ready: box.w > 0, can, close: isClose(view), fitted: isFit(view),
    frame, seen: seenOf(frame, box, (all.w - box.w) / 2),
    percent: can ? percentOf(view, box, content!) : null,
    // Вблизи — настоящие точки, а не размытие между ними. Меряем по самому большому варианту файла: иначе оригинал рядом
    // с результатом ×4 превращался бы в мозаику.
    pixels: can && (frame.width * density) / biggest >= 2,
  }
}
export type Zoom = ReturnType<typeof useZoom>
