// Кадр из описания иллюстрации, когда раскадровки для сцены нет. Модели нет: несколько правил по тексту, которые
// понимают, как авторы уроков описывают кадр, — «A → B → C», «карточки» в ёлочках, термины в `…`.
// Это запасной кадр: он всегда лучше карточки с описанием, но хуже кадра из раскадровки (art.json).
import type { Art, ArtItem, DeriveArt } from '../contract.ts'

// Сколько элементов помещается в кадр так, чтобы их можно было прочесть за время сцены.
const MAX_NODES = 5
const MAX_CARDS = 4
const MAX_TERMS = 6
const MAX_LABEL = 48 // длиннее — это уже фраза описания, а не подпись узла

/** Куски внутри обратных кавычек, по порядку, без повторов. */
export function backtickTerms(text: string): string[] {
  const pieces = text.split('`').filter((_, i) => i % 2 === 1).map((p) => p.trim()).filter((p) => p !== '')
  return [...new Set(pieces)]
}

/** Подписи в «ёлочках», без повторов. Ёлочки внутри `кода` не ищем: там их не бывает. */
export function quotedLabels(text: string): string[] {
  return [...new Set([...text.matchAll(/«([^«»]+)»/g)].map((m) => m[1].trim()).filter((p) => p !== ''))]
}

/**
 * Цепочка «A → B → C» из одного предложения: начало — после последнего «:» или ««» перед первой стрелкой, конец —
 * до «;», «»» или «,» после последней. Слово «блок» перед узлом — слово описания, а не подпись, его снимаем.
 */
export function arrowChain(text: string): ArtItem[] | null {
  const sentence = text.split(/(?<=[.!?»])\s+(?=[А-ЯЁA-Z«])/).find((s) => s.includes('→'))
  if (sentence === undefined) return null
  const first = sentence.indexOf('→')
  const last = sentence.lastIndexOf('→')
  const start = Math.max(sentence.lastIndexOf(':', first), sentence.lastIndexOf('«', first)) + 1
  const tail = sentence.slice(last + 1)
  const stop = tail.search(/[;»,]|\.(\s|$)/)
  const chain = sentence.slice(start, last + 1) + (stop === -1 ? tail : tail.slice(0, stop))
  const nodes = chain
    .split('→')
    .map((part) => part.trim().replace(/^блок(и)?\s+/i, '').replace(/[.»]+$/, '').trim())
  if (nodes.length < 2 || nodes.some((n) => n === '' || n.length > MAX_LABEL) || nodes.length > MAX_NODES) return null
  return nodes.map((text) => ({ text }))
}

/** «pytest — работает ли код» → заголовок и пояснение карточки. */
function card(label: string): ArtItem {
  const dash = label.indexOf(' — ')
  return dash === -1 ? { text: label } : { text: label.slice(0, dash), note: label.slice(dash + 3) }
}

export const deriveArt: DeriveArt = (illustration) => {
  const quoted = quotedLabels(illustration)
  // Три и больше подписей — почти всегда «карточки в ряд»; одна-две — подписи к схеме, и тогда главное — стрелки.
  if (quoted.length >= 3) return [{ kind: 'cards', cards: quoted.slice(0, MAX_CARDS).map(card) }]
  const chain = arrowChain(illustration)
  if (chain !== null) return [{ kind: 'flow', nodes: chain }]
  if (quoted.length === 2) return [{ kind: 'cards', cards: quoted.map(card) }]
  const terms = backtickTerms(illustration).slice(0, MAX_TERMS)
  if (terms.length > 0) return [{ kind: 'terms', terms } satisfies Art]
  // Описание без опор: кадр рисует только название сцены крупно (Film.tsx), а не пересказ описания.
  return []
}
