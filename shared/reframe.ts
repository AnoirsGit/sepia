// Смена кадра (шаг 13j): сколько дорисовать с каждой стороны, чтобы картинка w×h стала холстом нужной пропорции.
// Чистая функция без Node и без ComfyUI: её зовёт исполнитель на сервере и её же проверяют тесты и ops/reframe-check.py
// (там та же формула на Python — тест сверяет оба).

export const ASPECTS = ['9:16', '1:1', '4:5', '16:9'] as const
export type Aspect = (typeof ASPECTS)[number]
export const ANCHORS = ['center', 'top', 'bottom', 'left', 'right'] as const
export type Anchor = (typeof ANCHORS)[number]

export interface Pad {
  left: number
  top: number
  right: number
  bottom: number
  /** Размеры нового холста; оба кратны 16 — столько ждёт латентное пространство модели. */
  width: number
  height: number
}

const up16 = (n: number): number => Math.ceil(n / 16) * 16

/**
 * Поля вокруг картинки w×h для холста пропорции `aspect`. Исходник не сжимается и не режется: растёт только холст.
 * Узкая картинка растёт вширь, широкая — вверх и вниз; обе стороны холста округляются вверх до 16, поэтому пропорция
 * может отличаться от точной на пару процентов — это цена кратности. `anchor` — где остаётся исходник: `top` прижимает
 * его к верху (дорисовывается снизу), `left` — к левому краю; якорь не по той оси, где идёт рост, даёт центр.
 */
export function padFor(w: number, h: number, aspect: Aspect, anchor: Anchor): Pad {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error(`размер картинки ${w}×${h} не годится`)
  if (!(ASPECTS as readonly string[]).includes(aspect)) throw new Error(`неизвестная пропорция «${aspect}»`)
  if (!(ANCHORS as readonly string[]).includes(anchor)) throw new Error(`неизвестный якорь «${anchor}»`)
  const [aw, ah] = aspect.split(':').map(Number) as [number, number]
  const r = aw / ah
  let width: number
  let height: number
  if (w / h < r) {
    height = up16(h)
    width = Math.max(up16(Math.round(height * r)), up16(w))
  } else {
    width = up16(w)
    height = Math.max(up16(Math.round(width / r)), up16(h))
  }
  const ex = width - w
  const ey = height - h
  // Доля поля, которая идёт слева/сверху: 0 — исходник у левого/верхнего края, 1 — у правого/нижнего, остаток при нечётном — вправо/вниз.
  const left = anchor === 'left' ? 0 : anchor === 'right' ? ex : Math.floor(ex / 2)
  const top = anchor === 'top' ? 0 : anchor === 'bottom' ? ey : Math.floor(ey / 2)
  return { left, top, right: ex - left, bottom: ey - top, width, height }
}
