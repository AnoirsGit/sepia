import type { NewRun, Pipeline, Run, Step, Upload } from '@contract'
import { familyOfName } from '@/shared/lib/family'
import { familyFits, valueFits } from '@/features/new-run/model/models'
import { buildRequest, defaultValues, loadSave, selectPreset, setPresetVary, type Draft } from '@/features/new-run/model/request'

export function emptyDraft(p: Pipeline): Draft {
  return { values: defaultValues(p), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: loadSave(p.id) }
}

// ── Последние выбор по пайплайну: значения полей и стили. Папка и шаблон запоминает блок «Куда сохранить». ─────────
const lastKey = (id: string) => `sepia.last.${id}`
interface Last { values: Draft['values']; styles: string[]; loras?: Draft['loras'] }

export function loadLast(p: Pipeline): Draft {
  let d = emptyDraft(p)
  try {
    const v = JSON.parse(localStorage.getItem(lastKey(p.id)) ?? 'null') as Last | null
    if (v && typeof v === 'object') {
      // Запомненное могло устареть: файл модели или LoRA другого семейства (так в форму Qwen попал файл Krea 2) — отбрасываем.
      const kept = Object.fromEntries(Object.entries(v.values ?? {}).filter(([k, x]) => {
        const prm = p.params.find((q) => q.name === k)
        return !prm || valueFits(prm, x)
      }))
      const loras = (Array.isArray(v.loras) ? v.loras : []).filter((l) => !p.lora || familyFits({ family: p.lora.family }, familyOfName(l.name)))
      d = { ...d, values: { ...d.values, ...kept }, loras }
      const ids = (v.styles ?? []).filter((id) => p.presets?.some((x) => x.id === id))
      d = ids.length > 1 ? setPresetVary(d, ids) : ids.length === 1 ? selectPreset(p, d, ids[0]!) : d
    }
  } catch { /* память закрыта или битая — как в первый раз */ }
  return d
}
export function rememberLast(p: Pipeline, d: Draft): void {
  const styles = d.vary?.param === 'preset' ? d.vary.values : d.preset ? [d.preset] : []
  try { localStorage.setItem(lastKey(p.id), JSON.stringify({ values: d.values, styles, loras: d.loras } satisfies Last)) } catch { /* ничего */ }
}

/**
 * Файлы в черновик: в параметр «по файлам» — все; у отдельных полей (три товара баннера) — каждому свой по порядку.
 * Обязательному полю без своего файла достаётся первый, необязательное остаётся пустым.
 */
export function withUploads(p: Pipeline, d: Draft, uploads: Upload[]): Draft {
  const next: Draft['uploads'] = {}
  let i = 0
  for (const prm of p.params) {
    if (prm.type !== 'image' && prm.type !== 'video') continue
    if (p.each?.param === prm.name) { next[prm.name] = uploads.slice(0, p.each.max); continue }
    const own = uploads[i++] ?? (prm.required ? uploads[0] : undefined)
    next[prm.name] = own ? [own] : []
  }
  return { ...d, uploads: next }
}

/** Выбранные стили черновика — для подсветки чипов. */
export const pickedStyles = (d: Draft): string[] => (d.vary?.param === 'preset' ? d.vary.values : d.preset ? [d.preset] : [])

/**
 * Отметить стили: один — его значения ложатся в поля, несколько — сравнение, ни одного — стиля нет. Значения снятого
 * стиля уходят вместе с ним: останься они в полях, «снятый» стиль всё равно рисовал бы, а кнопка звала бы запускать.
 */
export function chooseStyles(p: Pipeline, d: Draft, ids: string[]): Draft {
  const values = { ...d.values }
  const base = defaultValues(p)
  for (const id of pickedStyles(d)) {
    for (const [name, v] of Object.entries(p.presets?.find((x) => x.id === id)?.values ?? {})) {
      if (values[name] !== v) continue // поле уже правил человек — это его слово, а не стиля
      if (name in base) values[name] = base[name]!
      else delete values[name]
    }
  }
  const clean: Draft = { ...d, values, vary: d.vary?.param === 'preset' ? null : d.vary }
  return ids.length > 1 ? setPresetVary(clean, ids) : selectPreset(p, clean, ids[0] ?? null)
}

/**
 * Нужен ли стиль, а он не выбран: у пайплайна есть пресеты, и без выбора запуск пошёл бы с «серыми» значениями по
 * умолчанию. Если подсказку человек уже поправил сам (или дописал слово-триггер LoRA), запуск со «своим» текстом разрешён.
 */
export const needsStyle = (p: Pipeline, d: Draft): boolean => {
  if (!p.presets?.length || pickedStyles(d).length > 0) return false
  const prm = p.params.find((x) => x.name === 'prompt')
  return !prm || d.values.prompt === undefined || d.values.prompt === prm.default
}

export function requestOf(p: Pipeline, d: Draft): NewRun { return buildRequest(p, d) }

/**
 * Часть прогона как отдельный прогон. Открыл одну картинку из восьми стилей и нажал «Повторить» — речь об этом файле в
 * этом стиле, а не обо всех восьми. `failed` — всё, у чего нет результата: готовое второй раз не считаем.
 */
export function partOfRun(run: Run, steps: Step[], part: number | 'failed'): Run {
  const mine = steps.filter((s) => (part === 'failed' ? s.status !== 'succeeded' && s.status !== 'skipped' : s.seq === part))
  if (!mine.length) return run
  const items = [...new Set(mine.flatMap((s) => (s.item === null ? [] : [s.item])))]
  const values = [...new Set(mine.flatMap((s) => (s.variant === null ? [] : [s.variant])))]
  const some: Run = { ...run, items: items.length ? items : run.items }
  if (!run.vary || !values.length) return some
  if (values.length === 1) return { ...some, vary: null, params: { ...run.params, [run.vary.param]: values[0]! } }
  return { ...some, vary: { ...run.vary, values } as Run['vary'] }
}

/** «Повторить с другими настройками»: прогон → черновик и файлы для панели задания. */
export function draftFromRun(p: Pipeline, run: Run, urlOf: (name: string) => string = () => ''): { draft: Draft; uploads: Upload[] } {
  const media = p.params.filter((x) => x.type === 'image' || x.type === 'video')
  const each = p.params.find((x) => x.name === p.each?.param)
  // Файлы лежат либо в шагах («каждый файл — шаг»), либо в отдельных полях; один и тот же в двух полях — один файл.
  const names = media.includes(each!) ? run.items.map(String) : [...new Set(media.map((x) => run.params[x.name]).filter((x) => x !== undefined).map(String))]
  const uploads: Upload[] = names.map((name) => ({
    name, original: run.itemNames?.[name] ?? (name.startsWith('fs:') ? name.split('/').pop()! : name), bytes: 0, url: urlOf(name), kind: media[0]!.type as 'image' | 'video', width: null, height: null, seconds: null,
  }))
  let d = emptyDraft(p)
  d = { ...d, values: { ...d.values, ...Object.fromEntries(Object.entries(run.params).filter(([k]) => k !== 'preset' && !media.some((x) => x.name === k))) } }
  if (each?.type === 'seed' && run.items.length) d = { ...d, values: { ...d.values, [each.name]: Number(run.items[0]) }, seedCount: run.items.length }
  if (each?.type === 'text') d = { ...d, values: { ...d.values, [each.name]: run.items.join('\n') } }
  if (run.vary?.param === 'preset') d = setPresetVary(d, run.vary.values.map(String))
  else if (run.vary) d = { ...d, vary: { param: run.vary.param, values: run.vary.values.map(String) } }
  else if (typeof run.params.preset === 'string') d = selectPreset(p, d, run.params.preset)
  if (run.loras?.length) d = { ...d, loras: run.loras }
  if (run.save) d = { ...d, save: { dir: run.save.dir ?? '', pattern: run.save.pattern ?? '', ...(run.save.root ? { root: run.save.root } : {}), ...(run.save.onTaken ? { onTaken: run.save.onTaken } : {}) } }
  return { draft: d, uploads }
}
