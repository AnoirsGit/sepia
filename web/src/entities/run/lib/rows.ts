import type { Media, Pipeline, RunDetail, Step } from '@contract'
import { itemLabel, stepCaption } from '@/shared/lib/labels'

export type TileState = 'ready' | 'waiting' | 'running' | 'failed' | 'unknown' | 'cancelled' | 'noresult' | 'skipped' | 'done' // done — команда клиента выполнена: файла у неё нет и не должно быть

/** Одна картинка (ролик, звук, текст) в ленте и на странице прогона: готовая или «тихая заглушка» с состоянием. */
export interface Tile {
  id: string
  /** Ключ варианта в просмотре: 'orig' у оригинала, иначе значение параметра сравнения (или 'result'). */
  cid: string
  label: string // «оригинал», «Акварель», «4x-UltraSharp»; у строки текста (шаг 9б) — сама строка
  kind: Media['kind']
  url: string | null // null — результата ещё нет
  state: TileState
  media: Media | null
  path: string | null
  gpuSeconds: number | null // null — карта не считала: оригинал, неготовый шаг или программа без карты (шаг 10)
  seq: number | null // номер шага; у оригинала null
  runId: string
  starred: boolean // отмечен как лучший
  error: string | null // почему упал шаг
}

/** Ряд — один исходный файл: оригинал первым, дальше его варианты по порядку шагов. */
export interface Row {
  name: string // имя на диске
  title: string // как называлось у человека
  tiles: Tile[]
}

const STATE: Record<Step['status'], TileState> = {
  succeeded: 'ready', submitted: 'running', submitting: 'running', pending: 'waiting', failed: 'failed', unknown: 'unknown', cancelled: 'cancelled', skipped: 'skipped',
}
export const TILE_WORD: Record<TileState, string> = {
  ready: '', done: 'выполнено', waiting: 'ждёт', running: 'считается…', failed: 'упало', unknown: 'исход неизвестен', cancelled: 'остановлено', noresult: 'нет результата', skipped: 'пропущено',
}

/**
 * Прогон → ряды превью для ленты. Если параметр деления на шаги — файл (картинка или видео), то по ряду на файл
 * с оригиналом первым; иначе (сиды, строки текста) один ряд из вариантов. Неготовые шаги остаются заглушками на своих
 * местах, чтобы в идущем прогоне превью просто «загорались» одно за другим.
 */
export function buildRows(detail: RunDetail, pipeline: Pipeline | undefined, originalUrl: (name: string) => string): Row[] {
  const { run, steps } = detail
  const each = pipeline?.each ? pipeline.params.find((p) => p.name === pipeline.each!.param) : undefined
  const fileKind = each?.type === 'image' ? 'image' : each?.type === 'video' ? 'video' : null
  // Шаг 9б: шаг — строка текста. Подпись плитки — сама строка; пока результата нет, плитка уже знает, что ждёт звук или текст.
  const lines = each?.type === 'text'
  const expected: Media['kind'] = fileKind ?? (pipeline?.kind === 'audio' || pipeline?.kind === 'video' ? pipeline.kind : lines ? 'text' : 'image')
  const finished = run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled'
  const tileOf = (s: Step): Tile => {
    const r = s.result
    const label = run.command ? run.command.argv[0]!.split('/').at(-1)! : lines
      ? [String(s.item ?? ''), s.variant === null ? '' : stepCaption(s, run, pipeline)].filter(Boolean).join(' · ')
      : s.variant === null && fileKind === null && s.item != null ? `сид ${s.item}` : stepCaption(s, run, pipeline)
    // В законченном прогоне шаг без результата уже не «ждёт»: он ничего не получит — так и говорим.
    const state: TileState = run.command && s.status === 'succeeded' ? 'done' : !r && finished && s.status !== 'failed' && s.status !== 'cancelled' && s.status !== 'skipped' ? 'noresult' : STATE[s.status]
    return {
      id: `${run.id}:${s.seq}`, cid: String(s.variant ?? 'result'), label, kind: r?.kind ?? expected, url: r?.url ?? null, state,
      media: r ?? null, path: r?.path ?? null, gpuSeconds: r && r.wallSeconds === undefined ? r.gpuSeconds : null, seq: s.seq, runId: run.id, starred: !!s.starred, error: s.error,
    }
  }
  if (!fileKind) {
    return [{ name: run.id, title: pipeline?.title ?? (run.command ? run.command.label || 'Команда' : run.pipelineId), tiles: steps.map((s, i) => ({ ...tileOf(s), cid: String(s.variant ?? `step-${i + 1}`) })) }]
  }
  const order: string[] = []
  const by = new Map<string, Step[]>()
  for (const s of steps) {
    const k = String(s.item)
    if (!by.has(k)) { by.set(k, []); order.push(k) }
    by.get(k)!.push(s)
  }
  return order.map((name) => {
    const mine = by.get(name)!
    const kind = mine.find((s) => s.result)?.result?.kind ?? fileKind
    return {
      name, title: itemLabel(run.itemNames, name),
      tiles: [
        { id: `${run.id}:orig:${name}`, cid: 'orig', label: 'оригинал', kind, url: originalUrl(name), state: 'ready', media: null, path: null, gpuSeconds: null, seq: null, runId: run.id, starred: false, error: null },
        ...mine.map(tileOf),
      ],
    }
  })
}

/** Сколько секунд карты ушло на прогон — по готовым шагам. */
export const gpuTotal = (detail: RunDetail) => detail.steps.reduce((a, s) => a + (s.result?.gpuSeconds ?? 0), 0)

/** Сколько шёл готовый шаг: секунды карты, а у программы без карты (шаг 10) — её время на часах. null — шаг не готов. */
export const stepSeconds = (s: Step): number | null => s.result ? s.result.wallSeconds ?? s.result.gpuSeconds : null

/** Какое слово день получает в ленте: «Сегодня», «Вчера» или дата. */
export function dayTitle(iso: string, now: number): string {
  const d = new Date(iso)
  const midnight = (t: number) => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime() }
  const diff = Math.round((midnight(now) - midnight(d.getTime())) / 86_400_000)
  if (diff <= 0) return 'Сегодня'
  if (diff === 1) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}

/** Ряды только из отмеченных результатов («только отмеченные» в ленте): оригинал и неотмеченное убираем, пустые ряды — тоже. */
export function onlyStarred(rows: Row[]): Row[] {
  return rows.map((r) => ({ ...r, tiles: r.tiles.filter((t) => t.starred) })).filter((r) => r.tiles.length > 0)
}

/** Сколько отмеченных результатов у прогона. */
export const starredCount = (detail: RunDetail): number => detail.steps.filter((s) => s.starred && s.result).length

/** Сколько осталось считать, секундами: оставшиеся шаги × средняя длина готового шага (или оценка пайплайна). */
export function secondsLeft(detail: RunDetail, pipeline: Pipeline | undefined): number {
  const done = detail.steps.filter((s) => s.result)
  const avg = done.length ? done.reduce((a, s) => a + (stepSeconds(s) ?? 0), 0) / done.length : pipeline?.estSeconds ?? 0
  const left = detail.steps.filter((s) => s.status !== 'succeeded' && s.status !== 'failed' && s.status !== 'cancelled' && s.status !== 'skipped').length
  return Math.round(left * (avg || pipeline?.estSeconds || 0))
}
