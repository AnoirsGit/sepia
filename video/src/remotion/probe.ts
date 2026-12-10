// Проверка раскладки изнутри кадра: что вылезло за безопасную зону или обрезано своей коробкой. Работает в браузере
// рендера (Remotion), когда у фильма `probe: true`, и пишет находки в консоль строкой `SEPIA_LAYOUT {...}` — её ловит
// src/check/layout.ts. Почему так, а не по пикселям готового mp4: пиксели видят только поля кадра, а обрезанная
// коробкой подпись внутри кадра выглядит как ровный край — её видит лишь раскладка (getBoundingClientRect).
import type { LayoutIssue } from '../contract.ts'

export const PROBE_TAG = 'SEPIA_LAYOUT'
const SLACK = 1.5 // px: сглаживание краёв и дробные пиксели — не находка

type Side = LayoutIssue['side']
interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

/** Насколько `r` вылезает из `box` и с какой стороны сильнее всего; null — не вылезает. */
function overflow(r: Rect, box: Rect): { side: Side; px: number } | null {
  const by: [Side, number][] = [
    ['top', box.top - r.top],
    ['right', r.right - box.right],
    ['bottom', r.bottom - box.bottom],
    ['left', box.left - r.left],
  ]
  const [side, px] = by.reduce((a, b) => (b[1] > a[1] ? b : a))
  return px > SLACK ? { side, px: Math.round(px) } : null
}

/** Видно ли элемент: прозрачность всей цепочки родителей (проявление элементов идёт через opacity). */
function visible(el: Element, root: Element): boolean {
  let alpha = 1
  for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) {
    const style = getComputedStyle(e)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    alpha *= Number(style.opacity)
  }
  return alpha > 0.1
}

/** Рамка или заливка у элемента: такие коробки (узел схемы, карточка) обрезанными тоже не годятся. */
function painted(el: Element): boolean {
  if (el instanceof SVGElement) return ['rect', 'path', 'line', 'polygon', 'circle', 'text'].includes(el.tagName.toLowerCase())
  const style = getComputedStyle(el)
  const solid = (color: string) => color !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(color)
  return (parseFloat(style.borderTopWidth) > 0 && solid(style.borderTopColor)) || solid(style.backgroundColor)
}

const short = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

/**
 * Обойти кадр от `root` (коробка безопасной зоны) и вернуть всё, что за ней или обрезано коробкой с `overflow`.
 * Задуманная обрезка помечена в разметке: `data-clip="scroll"` — окно терминала (строки уезжают вверх), кроме строк
 * `data-probe-key`; `data-clip="code"` — код, не влезший даже мелким шрифтом.
 */
export function measureLayout(root: HTMLElement): LayoutIssue[] {
  const zone = root.getBoundingClientRect()
  const issues: LayoutIssue[] = []
  const seen = new Set<string>()
  const add = (issue: LayoutIssue) => {
    const key = `${issue.kind}|${issue.what}|${issue.side}`
    if (!seen.has(key)) seen.add(key), issues.push(issue)
  }
  const check = (el: Element, r: Rect, what: string) => {
    if (r.right - r.left < 1 || r.bottom - r.top < 1) return
    const key = el.closest('[data-probe-key]') !== null
    // Видимая часть: то, что осталось после всех коробок с overflow. За безопасной зоной считаем только её —
    // обрезанное коробкой зритель и так не видит, это отдельная находка «обрезано».
    let seen: Rect = r
    let reported = false
    for (let a = el.parentElement; a && a !== root; a = a.parentElement) {
      const style = getComputedStyle(a)
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
      const box = a.getBoundingClientRect()
      const cut = overflow(r, box)
      if (cut && !reported) {
        const clip = a.getAttribute('data-clip')
        // Окно терминала режет задуманно (строки уезжают вверх), кроме подсвеченной строки.
        if (clip !== 'scroll' || key) add({ kind: key ? 'key' : clip === 'code' ? 'code' : 'clip', what, ...cut })
        reported = true
      }
      seen = { left: Math.max(seen.left, box.left), top: Math.max(seen.top, box.top), right: Math.min(seen.right, box.right), bottom: Math.min(seen.bottom, box.bottom) }
    }
    if (seen.right - seen.left < 1 || seen.bottom - seen.top < 1) return
    const out = overflow(seen, zone)
    if (out) add({ kind: 'zone', what, ...out })
  }

  // Текст — по самим буквам (Range), а не по коробке элемента: коробка бывает шире текста.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    const parent = node.parentElement
    if (!text.trim() || !parent || !visible(parent, root)) continue
    // Текст внутри svg <text> меряется как элемент: Range по нему в Chrome даёт пустой прямоугольник.
    const range = document.createRange()
    range.selectNodeContents(node)
    const r = parent instanceof SVGElement ? parent.getBoundingClientRect() : range.getBoundingClientRect()
    check(parent, r, short(text))
  }
  for (const el of root.querySelectorAll('*')) {
    if (!painted(el) || !visible(el, root)) continue
    check(el, el.getBoundingClientRect(), short(el.textContent ?? '') || 'рамка')
  }
  return issues
}
