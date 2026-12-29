// Почему очередь стоит — словами. Одна причина на весь список: в каждой строке она читалась бы как беда одного задания.
import type { Executor } from '@contract'
import type { Tone } from '@/shared/ui/StateBadge'
import { formatClock } from '@/shared/lib/format'
import type { QueueView } from './queue'
import { SILENT } from './strip'

export interface WaitCause {
  id: 'held' | 'offline' | 'failed' | 'starting' | 'sleeping' | 'unclaimed' | 'foreign' | 'unlisted' | 'behind'
  title: string
  /** Что это значит для заданий и что делать; делать нечего — так и сказано: начнутся сами, когда … */
  text: string
  tone: Tone
  /** Единственное, чем можно помочь отсюда: снять паузу или запустить ComfyUI ещё раз. */
  act: 'release' | 'start' | null
  /** Прогон, из-за которого ждём: его можно открыть. */
  runId?: string
}

/** Обработчик включают руками: у интерфейса такой кнопки нет, поэтому даём команду. */
const TURN_ON = 'обработчик — программа, которая берёт задания из очереди. Запусти его на компьютере с видеокартой командой «npm run worker».'

/** null — ждать некому или всё идёт своим чередом: номера и времени в строке хватает. */
export function waitCause(v: QueueView, ex: Executor | null, now: number): WaitCause | null {
  if (!v.next.length || !ex) return null
  const make = (id: WaitCause['id'], tone: Tone, title: string, text: string, more: Partial<WaitCause> = {}): WaitCause => ({ id, tone, title, text, act: null, ...more })
  // Паузу держит сервер, а не ПК с картой: она в силе, даже когда тот молчит.
  if (ex.state === 'held' || (ex.holdUntil && Date.parse(ex.holdUntil) > now)) {
    return make('held', 'approval', ex.holdUntil ? `Пауза до ${formatClock(ex.holdUntil)}` : 'Пауза', 'Карта отдана другой программе. Задания начнутся сами, когда пауза кончится.', { act: 'release' })
  }
  if (ex.state === 'offline') {
    return v.active.length
      ? make('offline', 'stopped', 'Не видно, что с картой', 'Задания идут по порядку, а когда начнётся следующее, сказать не могу.')
      : make('offline', 'stopped', 'Нет связи с видеокартой', `${SILENT} Задания сохранены и начнутся сами, когда связь вернётся.`)
  }
  if (ex.state === 'failed') return make('failed', 'fail', 'ComfyUI не запускается', 'Без него карта не считает. Задания сохранены и начнутся сами, когда он заработает.', { act: 'start' })
  if (ex.state === 'starting') return make('starting', 'running', 'Запускается ComfyUI', 'Задания начнутся сами, как только он ответит.')
  if (ex.state === 'sleeping') return make('sleeping', 'stopped', 'ComfyUI выключен', 'Без работы он не занимает память карты. Теперь работа есть — запустится сам, и задания начнутся.')
  if (v.unclaimed) return make('unclaimed', 'fail', 'Задания никто не берёт', `Карта свободна, но, похоже, выключен ${TURN_ON}`)
  if (!v.active.length && v.foreign.running.length) return make('foreign', 'cancelling', 'Карта занята не нами', 'В ComfyUI идёт задача, запущенная не из sepia. Задания начнутся сами после неё, а когда она кончится, неизвестно.')
  if (!v.active.length && v.unlisted.length) return make('unlisted', 'running', 'Карта досчитывает убранное задание', 'Его убрали из «Работ», но не остановили. Остальные начнутся сами после него.', { runId: v.unlisted[0]!.runId })
  if (v.foreign.running.length || v.foreign.pending.length) return make('behind', 'stopped', 'Впереди чужие задачи', 'Их поставили в ComfyUI не из sepia. Сколько они продлятся, неизвестно, поэтому время — самое раннее.')
  return null
}
