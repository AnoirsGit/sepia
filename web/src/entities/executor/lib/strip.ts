// Полоса состояния карты — чистая логика: слово + причина + цвет из строки исполнителя. Слова — из docs/ui.md.
import type { Executor } from '@contract'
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

export function stripOf(ex: Executor | null, nowMs: number, error: string | null = null): Strip {
  const make = (word: string, detail: string, tone: Tone, pulse = false): Strip => ({ word, detail, tone, pulse, line: detail ? `${word} · ${detail}` : word })
  if (!ex) return error ? make('нет связи', 'с сервисом sepia', 'fail') : make('проверяю карту…', '', 'stopped')
  switch (ex.state) {
    case 'ready': {
      const vram = ex.vramTotalMb != null && ex.vramUsedMb != null ? `память ${formatGb(ex.vramUsedMb)} из ${formatGb(ex.vramTotalMb)} ГБ` : ''
      return make('работает', vram, 'ok')
    }
    case 'starting': return make(`запускается… ${elapsedText(ex.since, nowMs)}`, '', 'running', true)
    case 'sleeping': return make('спит', ex.reason, 'stopped')
    case 'held': {
      const until = ex.holdUntil ? clockText(ex.holdUntil) : ''
      const rest = ex.reason.replace(HOLD_PREFIX, '')
      return make(until ? `пауза до ${until}` : 'пауза', rest === ex.reason && !until ? ex.reason : rest, 'approval')
    }
    case 'external':
      return ex.reason === 'занят не нами' ? make('занят не нами', 'ComfyUI запущен вручную', 'cancelling') : make('работает', ex.reason, 'ok')
    case 'failed': return make('не запускается', ex.reason.replace(/^ComfyUI не запускается: /, ''), 'fail')
    case 'offline': return make('не в сети', ex.reason, 'stopped')
  }
}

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
