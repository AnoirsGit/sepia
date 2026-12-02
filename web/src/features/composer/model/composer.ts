import type { NewRun, Pipeline, PipelineParam, Run, Upload } from '@contract'
import { familyOfName } from '@/shared/lib/family'
import { familyFits, valueFits } from '@/features/new-run/model/models'
import { buildRequest, defaultValues, loadSave, selectPreset, setPresetVary, type Draft } from '@/features/new-run/model/request'

/** Главные кнопки полосы: известные пайплайны получают человеческое слово; остальные уходят в «Ещё». */
export const PRIMARY: Record<string, { word: string; kind: 'image' | 'video' }> = {
  upscale: { word: 'Апскейл', kind: 'image' },
  // Стили — на Krea 2 по графу владельца (PN); Qwen Edit остаётся в «Ещё» (решение 03.12).
  'krea2-i2i': { word: 'Стили', kind: 'image' },
  'upscale-video': { word: 'Видео', kind: 'video' },
}

/** Параметр, в который кладутся файлы: первый с типом image/video. */
export const mediaParam = (p: Pipeline): PipelineParam | undefined => p.params.find((x) => x.type === 'image' || x.type === 'video')

/** Подходит ли пайплайн к загруженным файлам: вид совпал, а если файл один-единственный параметр (не «каждый файл — шаг») — файл должен быть один. */
export function accepts(p: Pipeline, kind: 'image' | 'video', count: number): boolean {
  const m = mediaParam(p)
  if (!m || m.type !== kind) return false
  return p.each?.param === m.name || count === 1
}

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

/** Файлы в черновик: в параметр «по файлам» — все, в остальные файловые — первый. */
export function withUploads(p: Pipeline, d: Draft, uploads: Upload[]): Draft {
  const next: Draft['uploads'] = {}
  for (const prm of p.params) {
    if (prm.type !== 'image' && prm.type !== 'video') continue
    next[prm.name] = p.each?.param === prm.name ? uploads : uploads.slice(0, 1)
  }
  return { ...d, uploads: next }
}

/** Выбранные стили черновика — для подсветки чипов. */
export const pickedStyles = (d: Draft): string[] => (d.vary?.param === 'preset' ? d.vary.values : d.preset ? [d.preset] : [])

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

/** «Повторить с другими настройками»: прогон → черновик и файлы для полосы. */
export function draftFromRun(p: Pipeline, run: Run, urlOf: (name: string) => string = () => ''): { draft: Draft; uploads: Upload[] } {
  const m = mediaParam(p)
  const uploads: Upload[] = m && p.each?.param === m.name
    ? run.items.map((it) => ({ name: String(it), original: run.itemNames?.[String(it)] ?? String(it), bytes: 0, url: urlOf(String(it)), kind: m.type as 'image' | 'video', width: null, height: null, seconds: null }))
    : []
  let d = emptyDraft(p)
  d = { ...d, values: { ...d.values, ...Object.fromEntries(Object.entries(run.params).filter(([k]) => k !== 'preset' && !(m && k === m.name))) } }
  if (run.vary?.param === 'preset') d = setPresetVary(d, run.vary.values.map(String))
  else if (run.vary) d = { ...d, vary: { param: run.vary.param, values: run.vary.values.map(String) } }
  else if (typeof run.params.preset === 'string') d = selectPreset(p, d, run.params.preset)
  if (run.loras?.length) d = { ...d, loras: run.loras }
  if (run.save) d = { ...d, save: { dir: run.save.dir ?? '', pattern: run.save.pattern ?? '', ...(run.save.root ? { root: run.save.root } : {}), ...(run.save.onTaken ? { onTaken: run.save.onTaken } : {}) } }
  return { draft: d, uploads }
}
