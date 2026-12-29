import type { Pipeline, Run, RunDetail } from '@contract'
import { withVariant } from '@/entities/pipeline/lib/groups'
import { eachWord, varyWord } from '@/shared/lib/units'
import { itemLabel, modelName, ruNumber, variantLabel } from '@/shared/lib/labels'

/** «Апскейл · 20 файлов» / «Товар в сцене · 3 сида» / «Апскейл · 2 файла × 4 модели». Что считаем — зависит от параметра `each`. */
/** Что именно задано в прогоне без сравнения: стиль, модель или «своя подсказка» — чтобы блоки одного пайплайна не сливались. */
function singleChoice(run: Run, pipeline: Pipeline | undefined): string {
  if (typeof run.params.preset === 'string') return variantLabel(run.params.preset, pipeline?.presets)
  if (typeof run.params.model === 'string') return modelName(run.params.model)
  const def = pipeline?.params.find((p) => p.name === 'prompt')?.default
  const prompt = run.params.prompt
  if (pipeline?.presets?.length && typeof prompt === 'string' && prompt !== def) return 'своя подсказка'
  return ''
}

/** Заголовок прогона по частям: что делали, над чем и каким способом. Нужен ленте и странице прогона. */
/** «+ LoRA: anime 0,8, film-grain 1» — какие свои LoRA использованы (у запуска без них пусто). */
export function lorasText(run: Pick<Run, 'loras'>): string {
  const l = run.loras ?? []
  if (!l.length) return ''
  return `+ LoRA: ${l.map((x) => `${(x.name.split('/').pop() ?? x.name).replace(/\.safetensors$/i, '')} ${ruNumber(x.strength)}`).join(', ')}`
}

/** «изменено в нодах: 3» — сколько входов графа правили руками (у запуска без правок пусто). */
export function nodesText(run: Pick<Run, 'nodes'>): string {
  const n = Object.values(run.nodes ?? {}).reduce((s, e) => s + Object.keys(e).length, 0)
  return n ? `изменено в нодах: ${n}` : ''
}

/** Имя из описания, если на входе JSON: название ролика или сцена Unity — иначе все такие прогоны в ленте одинаковы. */
function documentTitle(run: Run, pipeline: Pipeline | undefined): string {
  const p = pipeline?.params.find((x) => x.json), text = p && run.params[p.name]
  if (typeof text !== 'string') return ''
  try {
    const d = JSON.parse(text) as { title?: unknown; shot?: unknown } | null, t = d?.title ?? d?.shot
    return typeof t === 'string' ? t.trim().slice(0, 80) : ''
  } catch { return '' }
}

export function runHeading(run: Run, pipeline: Pipeline | undefined): { what: string; who: string; extra: string; loras: string } {
  const what = pipeline ? withVariant(pipeline.title, pipeline) : run.pipelineId
  const eachParam = pipeline?.each ? pipeline.params.find((x) => x.name === pipeline.each!.param) : undefined
  const n = run.items.length || run.steps
  // Один файл — его имя («cafe.png»), несколько — число файлов; сиды — «3 сида».
  const who = !eachParam ? documentTitle(run, pipeline) : eachParam.type === 'seed' ? eachWord('seed', n) : n === 1 ? itemLabel(run.itemNames, run.items[0] ?? null) : eachWord(eachParam.type, n)
  let extra = ''
  if (run.vary) {
    const p = run.vary.param
    const label = p === 'preset' || p === 'model' ? '' : `${pipeline?.params.find((x) => x.name === p)?.label ?? p} `
    extra = `${label}× ${varyWord(p, run.vary.values.length)}`.trim()
  } else extra = singleChoice(run, pipeline)
  return { what, who, extra, loras: [lorasText(run), nodesText(run)].filter(Boolean).join(' · ') }
}

/** «Апскейл · cafe.png × 4 модели» одной строкой. */
export function runTitle(run: Run, pipeline: Pipeline | undefined): string {
  const h = runHeading(run, pipeline)
  return [h.what, h.extra.startsWith('×') ? [h.who, h.extra].filter(Boolean).join(' ') : [h.who, h.extra].filter(Boolean).join(' · '), h.loras].filter(Boolean).join(' · ')
}

export function stepsDone(d: RunDetail | undefined): number {
  return d ? d.steps.filter((s) => s.status === 'succeeded').length : 0
}

/** Последний известный прогресс текущего шага по потоку событий (0–100). */
export function currentProgress(d: RunDetail): number {
  const cur = d.steps.find((s) => s.status === 'submitted')
  if (!cur) return 0
  for (let i = d.events.length - 1; i >= 0; i--) {
    const e = d.events[i]!
    if (e.type === 'step.progress' && e.payload.seq === cur.seq) return Number(e.payload.progress) || 0
    if (e.type === 'step.submitted' && e.payload.seq === cur.seq) return 0
  }
  return 0
}

/** Общий процент прогона: готовые шаги + доля текущего. */
export function runPercent(d: RunDetail): number {
  if (!d.run.steps) return 0
  return Math.min(100, Math.round(((stepsDone(d) + currentProgress(d) / 100) / d.run.steps) * 100))
}
