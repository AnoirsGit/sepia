// Математика приближения, одна на окно сравнения и просмотр на весь экран: чистые функции без DOM, чтобы их можно было
// проверить тестами. Лежит здесь, потому что фичи друг друга не импортируют.
//
// Модель: содержимое (картинка/видео в «опорном» размере) лежит по центру области, сдвинуто на (x, y) пикселей
// экрана и растянуто на scale = fitScale × zoom. zoom = 1 — «по размеру» (целиком в области), а «100%» —
// когда пиксель результата равен пикселю экрана (scale = 1). Про плотность экрана (devicePixelRatio) математика не знает:
// оба окна дают ей размер, уже поделённый на плотность, и тогда «100%» — это настоящая точка экрана.

export interface Size { w: number; h: number }
export interface View { zoom: number; x: number; y: number }

export const FIT: View = { zoom: 1, x: 0, y: 0 }
export const MAX_ZOOM_FLOOR = 8

export const valid = (s: Size) => s.w > 0 && s.h > 0

/** Во сколько раз растянуть содержимое, чтобы оно целиком влезло в область. */
export function fitScale(box: Size, content: Size): number {
  if (!valid(box) || !valid(content)) return 1
  return Math.min(box.w / content.w, box.h / content.h)
}

export const drawScale = (box: Size, content: Size, zoom: number) => fitScale(box, content) * zoom

/** Какой zoom даёт «100%»: пиксель результата в пиксель экрана. */
export const zoomFor100 = (box: Size, content: Size) => 1 / fitScale(box, content)

export function maxZoom(box: Size, content: Size): number {
  return Math.max(MAX_ZOOM_FLOOR, zoomFor100(box, content) * 4)
}

export const clampZoom = (z: number, box: Size, content: Size) => Math.min(maxZoom(box, content), Math.max(1, z))

/** Сдвиг не выпускает картинку из области: пока она меньше области — стоит по центру, иначе не дальше края. */
export function clampPan(v: View, box: Size, content: Size): View {
  const s = drawScale(box, content, v.zoom)
  const limX = Math.max(0, (content.w * s - box.w) / 2)
  const limY = Math.max(0, (content.h * s - box.h) / 2)
  const c = (n: number, lim: number) => Math.max(-lim, Math.min(lim, n))
  return { zoom: v.zoom, x: c(v.x, limX), y: c(v.y, limY) }
}

/** Масштаб колесом или щипком: точка под пальцем (anchor, от центра области) остаётся на месте. */
export function zoomAt(v: View, factor: number, anchor: { x: number; y: number }, box: Size, content: Size): View {
  const zoom = clampZoom(v.zoom * factor, box, content)
  const ratio = zoom / v.zoom
  return clampPan({ zoom, x: anchor.x - (anchor.x - v.x) * ratio, y: anchor.y - (anchor.y - v.y) * ratio }, box, content)
}

export const panBy = (v: View, dx: number, dy: number, box: Size, content: Size): View =>
  clampPan({ ...v, x: v.x + dx, y: v.y + dy }, box, content)

/** «100%», сохраняя центр взгляда. */
export function viewAt100(v: View, box: Size, content: Size): View {
  const zoom = clampZoom(zoomFor100(box, content), box, content)
  const ratio = zoom / v.zoom
  return clampPan({ zoom, x: v.x * ratio, y: v.y * ratio }, box, content)
}

/** Сколько процентов сейчас: 100 — пиксель в пиксель. */
export const percentOf = (v: View, box: Size, content: Size) => Math.round(drawScale(box, content, v.zoom) * 100)
