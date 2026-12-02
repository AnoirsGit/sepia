import type { Media, Pipeline, RunDetail, Step } from '@contract'
import { itemLabel, variantLabel } from '@/shared/lib/labels'

export type TileState = 'ready' | 'waiting' | 'running' | 'failed' | 'unknown' | 'cancelled'

/** Одна картинка (или ролик) в ленте и на странице прогона: готовая или «тихая заглушка» с состоянием. */
export interface Tile {
  id: string
  /** Ключ варианта в просмотре: 'orig' у оригинала, иначе значение параметра сравнения (или 'result'). */
  cid: string
  label: string // «оригинал», «Акварель», «4x-UltraSharp»
  kind: 'image' | 'video'
  url: string | null // null — результата ещё нет
  state: TileState
  media: Media | null
  path: string | null
  gpuSeconds: number | null
  seq: number | null // номер шага; у оригинала null
}

/** Ряд — один исходный файл: оригинал первым, дальше его варианты по порядку шагов. */
export interface Row {
  name: string // имя на диске
  title: string // как называлось у человека
  tiles: Tile[]
}

const STATE: Record<Step['status'], TileState> = {
  succeeded: 'ready', submitted: 'running', submitting: 'running', pending: 'waiting', failed: 'failed', unknown: 'unknown', cancelled: 'cancelled',
}
export const TILE_WORD: Record<TileState, string> = {
  ready: '', waiting: 'ждёт', running: 'считается…', failed: 'упало', unknown: 'исход неизвестен', cancelled: 'остановлено',
}

/**
 * Прогон → ряды превью для ленты. Если параметр деления на шаги — файл (картинка или видео), то по ряду на файл
 * с оригиналом первым; иначе (сиды) один ряд из вариантов. Неготовые шаги остаются заглушками на своих местах,
 * чтобы в идущем прогоне превью просто «загорались» одно за другим.
 */
export function buildRows(detail: RunDetail, pipeline: Pipeline | undefined, originalUrl: (name: string) => string): Row[] {
  const { run, steps } = detail
  const each = pipeline?.each ? pipeline.params.find((p) => p.name === pipeline.each!.param) : undefined
  const fileKind = each?.type === 'image' ? 'image' : each?.type === 'video' ? 'video' : null
  const presets = pipeline?.presets
  const tileOf = (s: Step): Tile => {
    const r = s.result
    const label = s.variant === null && fileKind === null ? `сид ${s.item}` : variantLabel(s.variant ?? run.params.preset ?? run.params.model ?? null, presets)
    return {
      id: `${run.id}:${s.seq}`, cid: String(s.variant ?? 'result'), label, kind: r?.kind ?? fileKind ?? 'image', url: r?.url ?? null, state: STATE[s.status],
      media: r ?? null, path: r?.path ?? null, gpuSeconds: r?.gpuSeconds ?? null, seq: s.seq,
    }
  }
  if (!fileKind) {
    return [{ name: run.id, title: pipeline?.title ?? run.pipelineId, tiles: steps.map((s, i) => ({ ...tileOf(s), cid: String(s.variant ?? `step-${i + 1}`) })) }]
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
        { id: `${run.id}:orig:${name}`, cid: 'orig', label: 'оригинал', kind, url: originalUrl(name), state: 'ready', media: null, path: null, gpuSeconds: null, seq: null },
        ...mine.map(tileOf),
      ],
    }
  })
}

/** Сколько секунд карты ушло на прогон — по готовым шагам. */
export const gpuTotal = (detail: RunDetail) => detail.steps.reduce((a, s) => a + (s.result?.gpuSeconds ?? 0), 0)

/** Какое слово день получает в ленте: «Сегодня», «Вчера» или дата. */
export function dayTitle(iso: string, now: number): string {
  const d = new Date(iso)
  const midnight = (t: number) => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime() }
  const diff = Math.round((midnight(now) - midnight(d.getTime())) / 86_400_000)
  if (diff <= 0) return 'Сегодня'
  if (diff === 1) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}
