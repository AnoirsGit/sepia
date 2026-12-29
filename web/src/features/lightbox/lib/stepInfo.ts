import type { ComfyMeta, Media, Pipeline, PipelineParam, Run, RunDetail, Step, Task, TaskId } from '@contract'
import { choiceOf, MODEL_PARAM, TASK_LABELS } from '@tasks'
import { ABOUT, taskPath, type DiskFile } from '@/entities/task/lib/about'
import { modelTitle } from '@/entities/task/lib/models'
import { offerFor } from '@/entities/task/lib/offer'
import { formatBytes, formatDuration, formatShortDate } from '@/shared/lib/format'
import { modelName, ruNumber, variantLabel } from '@/shared/lib/labels'
import type { LbCandidate } from '../model/store'

export interface InfoRow { label: string; value: string }
/** Текст параметра: подсказка, описание ролика. Длинный интерфейс свернёт сам. */
export interface InfoText { label: string; text: string; mono: boolean }

/** Что панель просмотра говорит о шаге. Все подписи — из описания пайплайна: новый пайплайн ничего здесь не меняет. */
export interface StepInfo {
  task: string
  model: string | null
  style: string | null
  params: InfoRow[]
  loras: InfoRow[]
  texts: InfoText[]
  /** Файлы-параметры, общие на весь прогон: «Фото товара». */
  inputs: Array<{ label: string; name: string; kind: 'image' | 'video' }>
  /** Исходник именно этого шага (имя, под которым он лежит): с ним складывают «до / после». */
  source: string | null
  /** Готовый файл на диске: его можно отдать следующей задаче. */
  file: DiskFile | null
}

export interface Found { run: Run; step: Step }

/**
 * Шаг, которым сделан открытый вариант. Экраны сравнения номера шага не передают — там узнаём его по самому файлу:
 * адрес вместе с путём на диске у двух шагов не совпадает.
 */
export function findStep(cand: LbCandidate, details: RunDetail[]): Found | null {
  for (const d of details) {
    if (cand.star && d.run.id !== cand.star.runId) continue
    const step = d.steps.find((s) => (cand.star ? s.seq === cand.star.seq : !!cand.path && s.result?.path === cand.path && s.result.url === cand.url))
    if (step) return { run: d.run, step }
  }
  return null
}

const isMedia = (p: PipelineParam) => p.type === 'image' || p.type === 'video'
const bare = (path: string) => (path.split('/').pop() ?? path).replace(/\.(safetensors|pth|pt|ckpt|gguf)$/i, '')

/** С какими значениями шёл шаг: по умолчанию ← запрос ← стиль ← своё у шага. Тот же порядок, что у сервера (`effective.ts`). */
function valuesOf(run: Run, step: Step, pipeline: Pipeline | undefined): { values: Record<string, string | number>; style: string | null } {
  const { preset, ...plain } = run.params
  const varied: Record<string, string | number> = run.vary && step.variant !== null ? { [run.vary.param]: step.variant } : {}
  const { preset: own, ...rest } = varied
  const id = own ?? preset
  const values: Record<string, string | number> = {}
  for (const p of pipeline?.params ?? []) if (p.default !== undefined) values[p.name] = p.default
  Object.assign(values, plain, pipeline?.presets?.find((x) => x.id === String(id))?.values, rest)
  if (pipeline?.each && step.item !== null) values[pipeline.each.param] = step.item
  return { values, style: id === undefined ? null : variantLabel(String(id), pipeline?.presets) }
}

/** Задача, модель и галочки словами каталога. Файла модели в каталоге уже нет — называем её по файлу, а не чужой строкой. */
function choiceWords(run: Run, pipeline: Pipeline | undefined, tasks: Task[], values: Record<string, string | number>): { task: string; model: string | null; toggles: InfoRow[] } {
  const wanted = values[MODEL_PARAM] === undefined ? null : String(values[MODEL_PARAM])
  const byFile = wanted === null ? null : modelName(wanted.split('/').pop()!)
  const own = run.command ? run.command.label || 'Команда' : pipeline?.title ?? run.pipelineId
  const c = choiceOf(tasks, run.pipelineId, values)
  const id = (c?.task ?? pipeline?.task ?? 'other') as TaskId
  // Имя — то же, что в меню: по нему задачу и ищут. «Другое» — это не дело, а ящик для своих графов: у них говорит за себя название.
  const task = id === 'other' ? own : TASK_LABELS[id]
  const row = c && tasks.find((t) => t.id === c.task)?.models.find((m) => m.id === c.model)
  if (!row || id === 'other') return { task, model: byFile, toggles: [] }
  const used = row.toggles.filter((t) => c.toggles.includes(t.id))
  const value = (used[0]?.target ?? row.target).params[MODEL_PARAM]
  const same = wanted === null || (value === undefined ? wanted === String(pipeline?.params.find((p) => p.name === MODEL_PARAM)?.default) : value === wanted)
  return { task, model: same ? modelTitle(row) : byFile, toggles: used.map((t) => ({ label: t.label, value: 'да' })) }
}

export function stepInfo(run: Run, step: Step, pipeline: Pipeline | undefined, tasks: Task[]): StepInfo {
  const { values, style } = valuesOf(run, step, pipeline)
  const { task, model, toggles } = choiceWords(run, pipeline, tasks, values)
  const all = pipeline?.params ?? []
  const params: InfoRow[] = [...toggles]
  const loras: InfoRow[] = []
  const texts: InfoText[] = []
  const inputs: StepInfo['inputs'] = []

  // Сила LoRA — отдельный параметр той же ноды. Её пишем при самой LoRA: строка «сила» без имени ничего не говорит.
  const strengths = new Set<string>()
  for (const p of all.filter((x) => x.type === 'lora')) {
    const near = all.filter((x) => x !== p && x.node === p.node && x.input.startsWith('strength'))
    near.forEach((x) => strengths.add(x.name))
    const name = values[p.name]
    const strength = near[0] && values[near[0].name]
    if (name === undefined || name === '' || (strength !== undefined && Number(strength) === 0)) continue // сила 0 — LoRA не участвовала
    loras.push({ label: bare(String(name)), value: strength === undefined ? '' : ruNumber(strength) })
  }
  for (const l of run.loras ?? []) loras.push({ label: bare(l.name), value: ruNumber(l.strength) })

  const firstText = all.find((p) => p.type === 'text')
  for (const p of all) {
    const v = values[p.name]
    if (v === undefined || v === '' || p.name === MODEL_PARAM || p.type === 'lora') continue
    const touched = String(v) !== String(p.default)
    if (isMedia(p)) {
      if (pipeline?.each?.param !== p.name) inputs.push({ label: p.label, name: String(v), kind: p.type as 'image' | 'video' })
    } else if (p.type === 'text') {
      // Стиль приносит с собой и свои «чего не надо». Человек выбрал стиль, а не эти слова — их не повторяем.
      const written = p.name in run.params || run.vary?.param === p.name || pipeline?.each?.param === p.name
      if ((touched && written) || p === firstText) texts.push({ label: p.label, text: String(v), mono: !!p.json })
    } else if (run.vary?.param === p.name) {
      params.push({ label: p.label, value: ruNumber(v) }) // то, что сравнивали, видно всегда
    } else if (!strengths.has(p.name) && (touched || p.type === 'seed' || (p.compare && Number(v) !== 0))) {
      // Важное — то, что тронули, и то, что описание само предлагает сравнивать. Остальное стоит как стояло.
      params.push({ label: p.label, value: p.type === 'model' ? modelName(bare(String(v))) : ruNumber(v) })
    }
  }
  const edits = Object.values(run.nodes ?? {}).reduce((n, e) => n + Object.keys(e).length, 0)
  if (edits) params.push({ label: 'Изменено в нодах', value: String(edits) })

  const each = all.find((p) => p.name === pipeline?.each?.param)
  const r = step.result
  return {
    task, model, style, params, loras, texts, inputs,
    source: each && isMedia(each) && step.item !== null ? String(step.item) : null,
    file: r && (r.kind === 'image' || r.kind === 'video') ? { root: r.root ?? 'outputs', path: r.path, kind: r.kind } : null,
  }
}

/**
 * То же про файл, который сделал сам ComfyUI: шага у него нет, но граф лежит внутри файла. `meta` ещё не пришла или
 * графа в файле нет — остаётся то, что известно всегда: чей файл и что с ним можно сделать дальше.
 */
export function comfyInfo(path: string, kind: 'image' | 'video', meta: ComfyMeta | null): StepInfo {
  return {
    task: 'Сделано в самом ComfyUI', style: null, texts: [], inputs: [], source: null, file: { root: 'comfy', path, kind },
    model: meta?.model ? modelName(bare(meta.model)) : null,
    params: [...(meta?.seed !== undefined ? [{ label: 'Сид', value: String(meta.seed) }] : []), ...(meta?.steps !== undefined ? [{ label: 'Шаги', value: String(meta.steps) }] : [])],
    loras: (meta?.loras ?? []).map((l) => ({ label: bare(l.name), value: l.strength === undefined ? '' : ruNumber(l.strength) })),
  }
}

export interface Size { width: number; height: number }
const sizeText = (s: Size) => `${s.width} × ${s.height}`

/** Сведения о самом файле. Чего не знаем — строки нет: прочерк человеку ничего не говорит. */
export function factRows(f: { media: Partial<Media> | null; before: Size | null; gpuSeconds: number | null; wallSeconds: number | null; doneAt: string | null }): InfoRow[] {
  const rows: InfoRow[] = []
  const now = f.media?.width && f.media.height ? { width: f.media.width, height: f.media.height } : null
  if (now) rows.push({ label: 'Размер', value: f.before && sizeText(f.before) !== sizeText(now) ? `${sizeText(f.before)} → ${sizeText(now)}` : sizeText(now) })
  if (f.media?.kind === 'video' && f.media.seconds != null) rows.push({ label: 'Длина', value: formatDuration(f.media.seconds) })
  if (f.media?.bytes != null) rows.push({ label: 'Вес', value: formatBytes(f.media.bytes) })
  if (f.wallSeconds !== null) rows.push({ label: 'Время работы', value: `${formatDuration(f.wallSeconds)}, без видеокарты` })
  else if (f.gpuSeconds !== null) rows.push({ label: 'Время карты', value: formatDuration(f.gpuSeconds) })
  if (f.doneAt) rows.push({ label: 'Сделано', value: formatShortDate(f.doneAt) })
  return rows
}

export interface NextTask { id: TaskId; label: string; phrase: string; to: string }

/** Что можно сделать с этим файлом дальше: ссылки на главный экран, где задача выбрана, а файл уже стоит. */
export function nextTasks(tasks: Task[], pipelines: Pipeline[], file: DiskFile | null): NextTask[] {
  if (!file) return []
  return offerFor(tasks, pipelines, file.kind, 1).map((t) => ({ id: t.id, label: t.label, phrase: ABOUT[t.id].phrase, to: taskPath(t.id, { file }) }))
}
