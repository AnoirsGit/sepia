import type { ComfyBatch, ComfyResult, RunDetail } from '@contract'
import { formatClock } from '@/shared/lib/format'

/** Что показывает лента: «sepia» — только свои прогоны, «ComfyUI» — только то, что сделал сам ComfyUI, «всё» — вперемешку по времени. */
export type FeedSource = 'sepia' | 'comfy' | 'all'
export const SOURCES: Array<{ id: FeedSource; label: string }> = [
  { id: 'sepia', label: 'sepia' },
  { id: 'comfy', label: 'ComfyUI' },
  { id: 'all', label: 'всё' },
]

const KEY = 'sepia.feed.source'
const isSource = (v: unknown): v is FeedSource => v === 'sepia' || v === 'comfy' || v === 'all'

/** Выбор запоминается в браузере; закрытое хранилище не ломает ленту — просто «sepia». */
export function loadSource(): FeedSource {
  try {
    const v = localStorage.getItem(KEY)
    return isSource(v) ? v : 'sepia'
  } catch {
    return 'sepia'
  }
}
export function saveSource(s: FeedSource): void {
  try { localStorage.setItem(KEY, s) } catch { /* без хранилища выбор живёт до перезагрузки */ }
}

/** Заголовок блока: «ComfyUI · портреты · 14:05»; файлы прямо в корне — «output». */
export function batchTitle(b: Pick<ComfyBatch, 'folder' | 'at'>): string {
  return `ComfyUI · ${b.folder || 'output'} · ${formatClock(b.at)}`
}

/** Подпись под заголовком: «4 файла», «видео». */
export function batchCount(items: ComfyResult[]): string {
  const n = items.length
  const word = n % 10 === 1 && n % 100 !== 11 ? 'файл' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'файла' : 'файлов'
  return `${n} ${word}`
}

export type FeedEntry = { kind: 'run'; at: number; detail: RunDetail } | { kind: 'comfy'; at: number; batch: ComfyBatch }

/** Прогоны и пачки ComfyUI в одну ленту по времени, свежее сверху. При равном времени прогон sepia выше. */
export function mergeByTime(runs: RunDetail[], batches: ComfyBatch[]): FeedEntry[] {
  const list: FeedEntry[] = [
    ...runs.map((detail): FeedEntry => ({ kind: 'run', at: Date.parse(detail.run.updatedAt), detail })),
    ...batches.map((batch): FeedEntry => ({ kind: 'comfy', at: Date.parse(batch.at), batch })),
  ]
  return list.sort((a, b) => b.at - a.at || (a.kind === b.kind ? 0 : a.kind === 'run' ? -1 : 1))
}

/** Дописать страницу к уже показанному: пачка, продолжившаяся на новой странице, склеивается, повторов нет. */
export function appendBatches(have: ComfyBatch[], more: ComfyBatch[]): ComfyBatch[] {
  const out = have.map((b) => ({ ...b, items: [...b.items] }))
  for (const b of more) {
    const same = out.find((x) => x.folder === b.folder && Math.abs(Date.parse(x.items[x.items.length - 1]!.mtime) - Date.parse(b.items[0]!.mtime)) <= 30_000)
    const seen = new Set(out.flatMap((x) => x.items.map((i) => i.fsItem)))
    const fresh = b.items.filter((i) => !seen.has(i.fsItem))
    if (!fresh.length) continue
    if (same) same.items.push(...fresh)
    else out.push({ ...b, items: fresh })
  }
  return out
}

/** Ссылка в полосу постановки: файл как вход `fs:`; `pipeline` — какой пайплайн нажать сразу (пусто — не выбирать). */
export function composeLink(r: Pick<ComfyResult, 'fsItem' | 'kind'>, pipeline?: string): string {
  const q = new URLSearchParams({ pc: r.fsItem.slice('fs:'.length), kind: r.kind, ...(pipeline ? { pipeline } : {}) })
  return `/?${q}`
}

/** Обратное: `pc=comfy/портреты/a.png` → корень, папка и имя. Нет корня или имени — null. */
export function parsePc(pc: string | null): { root: string; dir: string; name: string } | null {
  if (!pc) return null
  const parts = pc.split('/')
  if (parts.length < 2 || parts.some((p) => !p)) return null
  return { root: parts[0]!, dir: parts.slice(1, -1).join('/'), name: parts[parts.length - 1]! }
}
