import type { Pipeline } from '@contract'

// Группы воркфлоу: пайплайны с одним `group.id` — варианты одного замысла. Чистые функции, без DOM.

const rank = (p: Pipeline) => p.group?.order ?? 0

/** Варианты группы пайплайна по порядку (`group.order`, дальше — как в каталоге); без группы — он один. */
export function variantsOf(pipelines: Pipeline[], p: Pipeline): Pipeline[] {
  if (!p.group) return [p]
  const id = p.group.id
  return pipelines
    .map((x, i) => ({ x, i }))
    .filter(({ x }) => x.group?.id === id)
    .sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i)
    .map(({ x }) => x)
}

/** Список без повторов: группа — одним пунктом (её первый вариант), остальные как были. Порядок — по первому появлению. */
export function collapseGroups(pipelines: Pipeline[]): Pipeline[] {
  const out: Pipeline[] = []
  const seen = new Set<string>()
  for (const p of pipelines) {
    if (!p.group) { out.push(p); continue }
    if (seen.has(p.group.id)) continue
    seen.add(p.group.id)
    out.push(variantsOf(pipelines, p)[0]!)
  }
  return out
}

/** Подпись пункта списка: у группы — её название (иначе общая часть заголовка до « — »), у одиночки — заголовок. */
export function entryTitle(pipelines: Pipeline[], p: Pipeline): string {
  if (!p.group || variantsOf(pipelines, p).length < 2) return p.title
  return p.group.label ?? p.title.split(' — ')[0]!
}

/** Вариант той же группы, что и `p`, к которому относится пункт списка: `p` сам или вариант, выбранный сейчас. */
export const sameGroup = (a: Pipeline | undefined, b: Pipeline): boolean => !!a && (a.id === b.id || (!!a.group && a.group.id === b.group?.id))

/** Подпись варианта в заголовках прогона: добавляется, только если заголовок её ещё не содержит. */
export function withVariant(title: string, p: Pipeline | undefined): string {
  const v = p?.variant
  if (!v || title.toLowerCase().includes(v.toLowerCase())) return title
  return `${title} · ${v}`
}
