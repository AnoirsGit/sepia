// Состояние карты словами — чистая логика: слово + причина + цвет из строки исполнителя. Слова — из docs/ui.md.
import { needsCard } from '@tasks'
import type { ComfyJob, Executor, GpuStatus, Pipeline, Run } from '@contract'
import { isActive } from '@/entities/run/lib/status'
import type { Tone } from '@/shared/ui/StateBadge'
import { formatGb } from '@/shared/lib/format'

export interface Strip {
  word: string // одно слово (или короткая фраза): «спит», «запускается…», «пауза до 03:00»
  detail: string // причина или подробность, одной строкой
  tone: Tone
  pulse: boolean // точка мигает: что-то происходит
  /** Одной строкой для тестов, подсказок и узкой полосы: «спит · подниму, когда будет работа». */
  line: string
}

/** «0:23», «12:05» — сколько прошло от ISO-времени. */
export function elapsedText(sinceIso: string | null, nowMs: number): string {
  const t = sinceIso ? new Date(sinceIso).getTime() : NaN
  if (!Number.isFinite(t)) return '0:00'
  const s = Math.max(0, Math.floor((nowMs - t) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Время «03:00» из ISO — по местным часам. */
export const clockText = (iso: string): string => new Date(iso).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })

const HOLD_PREFIX = /^пауза до \d\d:\d\d( · )?/

/** Чем занята карта: своим заданием, чужой задачей ComfyUI, чем-то (чьё — ещё не узнали) или ничем. */
export type Busy = 'mine' | 'foreign' | 'some' | 'none'

/**
 * `comfyRunning` — сколько задач считает ComfyUI. Своего прогона среди последних нет — это ещё не чужая задача: свой мог
 * уехать из короткой ленты или его убрали из «Работ». Чья она, знает только очередь ComfyUI (`jobs`); null — не спросили.
 */
export function busyOf(runs: Array<Pick<Run, 'status' | 'pipelineId'>>, pipelines: Pipeline[], comfyRunning: number, jobs: ComfyJob[] | null): Busy {
  const onCard = (id: string) => { const p = pipelines.find((x) => x.id === id); return !p || needsCard(p) }
  if (runs.some((r) => isActive(r.status) && onCard(r.pipelineId))) return 'mine'
  if (comfyRunning === 0) return 'none'
  if (!jobs?.length) return 'some'
  return jobs.some((j) => j.source === 'sepia') ? 'mine' : 'foreign'
}

/** `busy` не знаем — «работает»; знаем — говорим прямо: «считает», «свободна», «занята не нами». */
export function stripOf(ex: Executor | null, nowMs: number, error: string | null = null, busy?: Busy): Strip {
  const make = (word: string, detail: string, tone: Tone, pulse = false): Strip => ({ word, detail, tone, pulse, line: detail ? `${word} · ${detail}` : word })
  const alive = (detail: string): Strip =>
    busy === 'mine' ? make('считает', detail, 'running', true) : busy === 'foreign' ? make('занята не нами', detail, 'cancelling') : make(busy === 'none' ? 'свободна' : 'работает', detail, 'ok')
  if (!ex) return error ? make('нет связи', 'с сервисом sepia', 'fail') : make('проверяю карту…', '', 'stopped')
  switch (ex.state) {
    case 'ready': {
      const vram = ex.vramTotalMb != null && ex.vramUsedMb != null ? `память ${formatGb(ex.vramUsedMb)} из ${formatGb(ex.vramTotalMb)} ГБ` : ''
      return alive(vram)
    }
    case 'starting': return make(`запускается… ${elapsedText(ex.since, nowMs)}`, '', 'running', true)
    case 'sleeping': return make('спит', ex.reason, 'stopped')
    case 'held': {
      const until = ex.holdUntil ? clockText(ex.holdUntil) : ''
      const rest = ex.reason.replace(HOLD_PREFIX, '')
      return make(until ? `пауза до ${until}` : 'пауза', rest === ex.reason && !until ? ex.reason : rest, 'approval')
    }
    case 'external':
      return ex.reason === 'занят не нами' && busy !== 'mine' && busy !== 'some' ? make('занята не нами', 'ComfyUI запущен вручную', 'cancelling') : alive(ex.reason)
    case 'failed': return make('не запускается', ex.reason.replace(/^ComfyUI не запускается: /, ''), 'fail')
    case 'offline': return make('не в сети', ex.reason, 'stopped')
  }
}

/**
 * Почему о карте не слышно. Ответ сервера («sepia-gate молчит») — для журнала: человеку надо знать, что проверить и чем
 * включить. Причин две, и отличить их отсюда нельзя, поэтому называем обе.
 */
export const SILENT = 'Выключен компьютер, где стоит карта, или сторож — программа, которая за ней следит. Сторож включается на том же компьютере командой «npm run gate».'

/** Что это состояние значит для заданий — одной-двумя фразами: человек открывает страницу с вопросом «почему всё ждёт». */
export function cardHelp(ex: Executor | null, busy: Busy, error: string | null = null): string {
  if (!ex) return error ?? 'Спрашиваю, что с картой…'
  const why = ex.reason.replace(/^ComfyUI не запускается: /, '')
  switch (ex.state) {
    case 'ready':
    case 'external':
      if (busy === 'mine') return 'Новые задания встают в очередь и идут по порядку.'
      if (busy === 'some') return 'Карта что-то считает. Новые задания начнутся, как только она освободится.'
      return busy === 'foreign' ? 'В ComfyUI идёт задача, запущенная не из sepia. Свои задания начнутся после неё: чужое sepia не трогает.' : 'Новое задание начнётся сразу.'
    case 'starting': return 'Запускается ComfyUI. Задания начнутся, как только он ответит.'
    case 'sleeping': return 'ComfyUI выключен, память карты свободна. Появится задание — запустится сам.'
    case 'held': return 'Карта отдана другой программе. Задания можно ставить: они пойдут, когда пауза кончится.'
    case 'failed': return `${why ? `${why}. ` : ''}Задания сохраняются и начнутся, когда ComfyUI заработает.`
    case 'offline':
      if (busy === 'mine') return 'Сведений о карте нет, но задание идёт.' // без gate воркер спрашивает ComfyUI сам
      return `${SILENT} Задания сохраняются и начнутся, когда связь вернётся.`
  }
}

export interface CardMemory { usedMb: number; totalMb: number; percent: number }

/**
 * Память карты — одно число на все экраны. Первым идёт замер gate: он видит всю карту и чаще обновляется; ответ
 * ComfyUI — запасной. Раньше шапка и страница брали разные источники и показывали разное.
 */
export function memoryOf(ex: Executor | null, gpu: GpuStatus | null): CardMemory | null {
  const make = (usedMb: number, totalMb: number): CardMemory => ({ usedMb, totalMb, percent: Math.min(100, Math.round((usedMb / totalMb) * 100)) })
  if (ex?.vramUsedMb != null && ex.vramTotalMb) return make(ex.vramUsedMb, ex.vramTotalMb)
  if (gpu?.vramFreeMb != null && gpu.vramTotalMb) return make(gpu.vramTotalMb - gpu.vramFreeMb, gpu.vramTotalMb)
  return null
}

/** «cuda:0 NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync» → «NVIDIA GeForce RTX 5060 Ti». */
export const deviceName = (raw: string | null): string | null => raw?.replace(/^cuda:\d+\s+/, '').replace(/\s+:\s+\S+$/, '') ?? null

/** Что показывать кнопками при этом состоянии. */
export function controlsOf(ex: Executor | null): { start: boolean; hold: boolean; release: boolean } {
  if (!ex || ex.state === 'offline') return { start: false, hold: false, release: false } // gate молчит: кнопки некому исполнить
  const held = ex.state === 'held'
  return {
    start: ex.state === 'sleeping' || ex.state === 'failed',
    hold: !held,
    release: held,
  }
}

export interface HoldPreset { id: string; label: string; until: Date }

/** Ближайшее наступление «часов:минут» строго после `now`: сегодня, если ещё не прошло, иначе завтра. */
export function nextClock(now: Date, hours: number, minutes = 0): Date {
  const d = new Date(now)
  d.setHours(hours, minutes, 0, 0)
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return d
}

/** «Играю до …»: час, три часа, до утра (09:00). */
export function holdPresets(now: Date): HoldPreset[] {
  const plus = (h: number) => new Date(now.getTime() + h * 3600_000)
  return [
    { id: '1h', label: '1 час', until: plus(1) },
    { id: '3h', label: '3 часа', until: plus(3) },
    { id: 'morning', label: 'до утра (09:00)', until: nextClock(now, 9) },
  ]
}

/** «23:30» из поля ввода → ближайшее такое время; не время — null. */
export function parseClock(text: string, now: Date): Date | null {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(text)
  if (!m) return null
  const h = Number(m[1]); const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return nextClock(now, h, min)
}
