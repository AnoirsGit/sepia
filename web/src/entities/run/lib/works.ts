import type { ComfyBatch, Media, Pipeline, RunDetail, Step, TaskId } from '@contract'
import { TASK_LABELS } from '@tasks'
import { mediaParam } from '@/entities/pipeline/lib/media'
import { stepCaption } from '@/shared/lib/labels'
import { buildRows, dayTitle } from './rows'
import { runHeading } from './summary'

/**
 * Одна готовая вещь на странице «Работы»: результат шага или файл, который сделал сам ComfyUI. Прогон человеку тут не
 * нужен — он ищет картинку; но откуда она, помним: по этому открываются просмотр, сравнение и сам прогон.
 */
export interface Work {
  id: string // `<прогон>:<шаг>`, у файла ComfyUI — `fs:comfy/…`; он же ключ плитки
  runId: string | null // null — сделано в самом ComfyUI
  seq: number | null
  /** Какой ряд ленты это (см. `buildRows`): в просмотре рядом лежат остальные варианты того же ряда. */
  row: string
  item: string | null // исходный файл, если прогон делился на шаги по файлам: по нему работает «сравнение по файлу»
  kind: Media['kind']
  title: string // имя файла у человека; у звука и текста — сама строка
  how: string // чем сделано: «Акварель», «×4, резкий», «сид 42»; пусто — сказать нечего, подпишет задача
  task: TaskId | null // null — задачи нет: файл ComfyUI
  url: string
  thumb: string | null // null — отдельного превью нет, показывать сам файл
  root: string // где лежит: корень и путь от него — так файл уходит в следующую задачу
  path: string
  width: number | null
  height: number | null
  seconds: number | null
  text: string | null
  starred: boolean | null // null — звезды не бывает
  at: string // когда готово
  find: string // по чему ищем: имена, задача, подсказка, чем сделано
}

const base = (p: string) => p.split('/').at(-1)!
const plain = (s: string) => s.toLowerCase().replaceAll('ё', 'е')

const dayStart = (iso: string) => new Date(iso).setHours(0, 0, 0, 0)
/** Сортировка устойчивая: внутри дня остаётся порядок, в котором прогоны пришли, а в прогоне — порядок шагов. */
const newDaysFirst = (works: Work[]) => works.sort((a, b) => dayStart(b.at) - dayStart(a.at))

/**
 * Чем сделан шаг. Слово «результат» из ленты здесь лишнее: на этой странице всё — результаты. А пайплайн без своей
 * задачи называем по имени: «Другое» под картинкой ничего не скажет.
 */
function howOf(s: Step, d: RunDetail, p: Pipeline | undefined, each: string | undefined): string {
  const own = p && !p.task ? p.title : ''
  if (s.variant === null && (each === 'text' || !p)) return own
  if (s.variant === null && each === 'seed' && s.item != null) return `сид ${s.item}`
  const c = stepCaption(s, d.run, p)
  return c === 'результат' ? own : c
}

/** Готовые шаги прогонов → работы. Дни — новые сверху; внутри дня порядок прогонов и шагов тот же, что в ленте. */
export function worksOf(details: RunDetail[], pipelines: Pipeline[], thumbUrl: (r: NonNullable<Step['result']>) => string | null): Work[] {
  const out = details.flatMap((d) => {
    const { run } = d
    const p = pipelines.find((x) => x.id === run.pipelineId)
    const each = p?.each ? p.params.find((x) => x.name === p.each!.param)?.type : undefined
    const byFile = each === 'image' || each === 'video'
    const human = (v: unknown) => (v == null || v === '' ? '' : run.itemNames?.[String(v)] ?? base(String(v)))
    // Имя вещи: файл шага, у звука и текста — строка, иначе общий вход прогона (фото товара) или название из описания.
    const media = p && mediaParam(p)
    const common = (media && human(run.params[media.name])) || (each ? '' : runHeading(run, p).who)
    const prompts = p ? p.params.filter((x) => x.type === 'text' && !x.json).map((x) => run.params[x.name]) : [run.params.prompt]
    const steps = new Map(d.steps.map((s) => [s.seq, s]))
    return buildRows(d, p, (n) => n).flatMap((row) => row.tiles.flatMap((t): Work[] => {
      const s = t.seq === null ? undefined : steps.get(t.seq)
      const r = s?.result
      if (!s || !r || t.state !== 'ready' || !t.url) return []
      const own = byFile ? human(s.item) : each === 'text' ? String(s.item ?? '') : run.itemNames?.[String(s.item)] ?? ''
      const how = howOf(s, d, p, each)
      const title = own || common || base(r.path)
      return [{
        id: t.id, runId: run.id, seq: s.seq, row: row.name, item: byFile && s.item != null ? String(s.item) : null,
        kind: r.kind, title, how, task: p?.task ?? 'other', url: r.url, thumb: thumbUrl(r), root: r.root ?? 'outputs', path: r.path,
        width: r.width, height: r.height, seconds: r.seconds, text: r.text ?? null, starred: !!s.starred, at: s.updatedAt,
        find: plain([title, r.path, how, p?.title, TASK_LABELS[p?.task ?? 'other'], ...prompts].filter(Boolean).join('\n')),
      }]
    }))
  })
  return newDaysFirst(out)
}

/** Файлы, которые сделал сам ComfyUI: звезды и прогона у них нет, остальное — те же плитки. */
export function comfyWorks(batches: ComfyBatch[]): Work[] {
  return newDaysFirst(batches.flatMap((b) => b.items.map((i): Work => ({
    id: i.fsItem, runId: null, seq: null, row: i.fsItem, item: null, kind: i.kind, title: i.name, how: i.folder, task: null,
    url: i.file, thumb: i.thumb, root: 'comfy', path: `${i.folder ? `${i.folder}/` : ''}${i.name}`,
    width: i.width ?? null, height: i.height ?? null, seconds: null, text: null, starred: null, at: i.mtime, find: plain(`${i.folder}/${i.name}`),
  }))))
}

/** Что показываем. Живёт в адресе: «назад» возвращает фильтр, а ссылку можно сохранить. */
export interface WorksFilter { show: 'all' | 'starred' | 'comfy'; task: string | null }

export function readFilter(q: URLSearchParams): WorksFilter {
  const show = q.get('show')
  return { show: show === 'starred' || show === 'comfy' ? show : 'all', task: q.get('task') }
}

export function worksPath(f: WorksFilter): string {
  const q = new URLSearchParams({ ...(f.show !== 'all' ? { show: f.show } : {}), ...(f.task ? { task: f.task } : {}) })
  return `/works${q.size ? `?${q}` : ''}`
}

/** Фильтр и поиск: каждое слово должно где-то найтись, порядок слов не важен. Откуда файлы (`comfy`) — решает страница. */
export function filterWorks(works: Work[], f: WorksFilter, query = ''): Work[] {
  const words = plain(query).split(/\s+/).filter(Boolean)
  return works.filter((w) => (f.show !== 'starred' || w.starred) && (!f.task || w.task === f.task) && words.every((x) => w.find.includes(x)))
}

export interface WorksCount { all: number; starred: number; tasks: Partial<Record<TaskId, number>> }
export function countWorks(works: Work[]): WorksCount {
  const c: WorksCount = { all: works.length, starred: 0, tasks: {} }
  for (const w of works) {
    if (w.starred) c.starred++
    if (w.task) c.tasks[w.task] = (c.tasks[w.task] ?? 0) + 1
  }
  return c
}

/** Работы по дням. На входе они уже стоят по времени, поэтому день — просто подряд идущий кусок. */
export function byDay(works: Work[], now: number): Array<{ key: number; title: string; items: Work[] }> {
  const days: Array<{ key: number; title: string; items: Work[] }> = []
  for (const w of works) {
    const key = dayStart(w.at)
    const last = days.at(-1)
    if (last?.key === key) last.items.push(w)
    else days.push({ key, title: dayTitle(w.at, now), items: [w] })
  }
  return days
}

/**
 * Новый список на старых объектах: лента перечитывается раз в 2 секунды, и без этого каждый раз перерисовывались бы
 * сотни плиток, хотя поменялась одна или ни одной.
 */
export function reuseWorks(prev: Work[], next: Work[]): Work[] {
  const old = new Map(prev.map((w) => [w.id, w]))
  const out = next.map((w) => {
    const o = old.get(w.id)
    return o && (Object.keys(w) as Array<keyof Work>).every((k) => o[k] === w[k]) ? o : w
  })
  return out.length === prev.length && out.every((w, i) => w === prev[i]) ? prev : out
}
