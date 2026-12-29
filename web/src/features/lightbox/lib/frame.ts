// Где на экране картинка просмотра: чистые функции без DOM. Сам масштаб и сдвиг считает `shared/lib/zoom.ts`.
import { clampPan, drawScale, FIT, viewAt100, zoomAt, zoomFor100, type Size, type View } from '@/shared/lib/zoom'

export interface Rect { left: number; top: number; width: number; height: number }

/** Приближено заметно, а не на сотую долю: трекпад оставляет такие хвосты, и картинка «почти вписана» — это вписана. */
export const isClose = (v: View) => v.zoom > 1.01
/** Не приближено и не уменьшено до 100%: возвращать «вписать» нечего. */
export const isFit = (v: View) => Math.abs(v.zoom - 1) <= 0.01

/**
 * Место картинки внутри отведённого ей (`box`). Края ставим ровно на точки экрана: на полпикселя мимо браузер смешал бы
 * соседние точки, и на 100% картинка выглядела бы мягче, чем она есть. Размер неизвестен — отдаём всё место.
 */
export function frameOf(view: View, box: Size, content: Size | null, density: number): Rect {
  if (!content) return { left: 0, top: 0, width: box.w, height: box.h }
  const v = clampPan(view, box, content)
  const s = drawScale(box, content, v.zoom)
  const [width, height] = [content.w * s, content.h * s]
  const snap = (n: number) => Math.round(n * density) / density
  return { left: snap((box.w - width) / 2 + v.x), top: snap((box.h - height) / 2 + v.y), width, height }
}

/** Видимая часть картинки: по ней ходит черта «до / после». `side` — сколько видно сбоку от `box`, за его полями. */
export function seenOf(f: Rect, box: Size, side: number): Rect {
  const left = Math.max(f.left, -side)
  const top = Math.max(f.top, 0)
  return { left, top, width: Math.min(f.left + f.width, box.w + side) - left, height: Math.min(f.top + f.height, box.h) - top }
}

interface Point { x: number; y: number }

/**
 * Ближе или дальше. Пределы у вариантов разные, а у маленькой картинки 100% меньше, чем «вписать»: за пределом стоим на
 * месте, иначе «ближе» вдруг отодвигало бы, а «дальше» — приближало. От маленьких 100% растём плавно, а не прыжком.
 */
export function scale(v: View, factor: number, at: Point, box: Size, content: Size): View {
  if (factor > 1 && v.zoom * factor < 1) return { zoom: v.zoom * factor, x: 0, y: 0 }
  const n = zoomAt(v, factor, at, box, content)
  return (factor > 1) === (n.zoom > v.zoom) ? n : v
}

/** Ровно 100%. Картинка меньше экрана для этого уменьшается: растянутая она уже размыта, и о резкости по ней не судят. */
export function full(v: View, box: Size, content: Size): View {
  const zoom = zoomFor100(box, content)
  return zoom < 1 ? { zoom, x: 0, y: 0 } : viewAt100(v, box, content)
}

/** Двойной щелчок: «вписать ↔ 100%» у точки под указателем. Щёлкают, чтобы приблизить: где 100% не крупнее — вдвое. */
export function toggle(v: View, at: Point, box: Size, content: Size): View {
  if (isClose(v)) return FIT
  const zoom = zoomFor100(box, content)
  return zoomAt(v, (isClose({ ...v, zoom }) ? zoom : 2) / v.zoom, at, box, content)
}
