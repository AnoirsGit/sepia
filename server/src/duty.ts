// Регулятор карты (шаг 9д): карта работает не больше `GPU_DUTY` процентов времени и не горячее `GPU_TEMP_MAX`.
//
// Способ — паузы между работами, а не вмешательство в идущую: после работы длиной t карта отдыхает t·(100−D)/D.
// Отдых общий на машину: кто закончил, пишет «не раньше такого-то времени» в файл, а кто начинает — ждёт. Будь пауза
// личной, её тут же заняла бы соседняя программа, и карта осталась бы занятой на все сто.
//
// Договор с программами мимо sepia — два файла: настройка (`GPU_DUTY=80`, `GPU_TEMP_MAX=75`) и отдых (одно число: секунды
// epoch, можно с дробью). Модуль без зависимостей: его зовёт и сторож команды — отдельный маленький процесс.
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface DutyFiles { settings: string; cooldown: string; smi: string }
export interface Duty { duty: number; tempMax: number }

const DEFAULT: Duty = { duty: 80, tempMax: 75 }
const HYSTERESIS = 5 // ждём, пока не остынет на столько ниже предела: иначе старт и остановка чередовались бы на границе

/** Настройка читается заново перед каждой работой: правка действует со следующей, идущую не трогает. */
export function readDuty(file: string): Duty {
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return { ...DEFAULT } }
  const num = (name: string, min: number, max: number, d: number) => {
    const m = [...text.matchAll(new RegExp(`^\\s*(?:export\\s+)?${name}=["']?([0-9.]+)["']?\\s*(?:#.*)?$`, 'gm'))].at(-1)
    const n = m ? Number(m[1]) : NaN
    return n >= min && n <= max ? n : d
  }
  return { duty: num('GPU_DUTY', 1, 100, DEFAULT.duty), tempMax: num('GPU_TEMP_MAX', 30, 110, DEFAULT.tempMax) }
}

export const restMs = (seconds: number, duty: number): number => Math.round((seconds * 1000 * (100 - duty)) / duty)

/** До какого времени карта отдыхает, мс. Файла нет, в нём не число или число не похоже на секунды epoch — 0: мусор карту не держит. */
export function cooldownUntil(file: string): number {
  let n = NaN
  try { n = Number(readFileSync(file, 'utf8').trim()) } catch { /* отдыха нет */ }
  return n > 0 && n < 1e11 ? n * 1000 : 0
}

/**
 * Карта отработала `seconds` — записать общий отдых. Большее из двух времён: короткая работа не отменяет отдыха после
 * длинной. Запись — переименованием: читатель видит либо прежнее число, либо новое.
 */
export function restAfter(f: DutyFiles, seconds: number, now = Date.now()): void {
  const until = now + restMs(seconds, readDuty(f.settings).duty)
  if (until <= now || until <= cooldownUntil(f.cooldown)) return
  const tmp = `${f.cooldown}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(f.cooldown), { recursive: true })
    writeFileSync(tmp, `${(until / 1000).toFixed(3)}\n`)
    renameSync(tmp, f.cooldown)
  } catch { /* отдых не записался — работа всё равно сделана, ронять её итог из-за этого нельзя */ }
}

/** Температура карты, °C; null — nvidia-smi не ответил: «не знаю» запуск не держит. */
function temperature(smi: string): Promise<number | null> {
  return new Promise((r) => {
    execFile(smi, ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 5000 }, (e, out) => {
      const line = e ? '' : String(out).split('\n')[0]!.trim()
      r(line !== '' && Number.isFinite(Number(line)) ? Number(line) : null)
    })
  })
}

/**
 * Дождаться, пока карте можно работать: кончится общий отдых, потом — остынет, если горячее предела. Возвращает,
 * сколько секунд ждали. `waiting` — фраза для человека при начале каждого ожидания; `halt()` прерывает сразу.
 */
export async function coolFor(f: DutyFiles, o: { halt: () => boolean; waiting?: (reason: string) => void | Promise<void>; pollMs?: number }): Promise<number> {
  const poll = o.pollMs ?? 500
  const t0 = Date.now()
  let waited = false
  const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
  for (let told = false; !o.halt();) {
    const left = cooldownUntil(f.cooldown) - Date.now() // читаем каждый круг: отдых могли продлить
    if (left <= 0) break
    if (!told) { told = waited = true; await o.waiting?.(`карта отдыхает ещё ${Math.ceil(left / 1000)} с: работает не больше ${readDuty(f.settings).duty} % времени`) }
    await nap(Math.min(left, poll))
  }
  const { tempMax } = readDuty(f.settings)
  let t = o.halt() ? null : await temperature(f.smi)
  if (t !== null && t > tempMax) {
    waited = true
    await o.waiting?.(`карта горячая: ${t} °C — жду, пока остынет до ${tempMax - HYSTERESIS}`)
    while (t !== null && t > tempMax - HYSTERESIS && !o.halt()) {
      for (const end = Date.now() + poll * 6; Date.now() < end && !o.halt();) await nap(Math.min(poll, end - Date.now()))
      t = await temperature(f.smi)
    }
  }
  return waited ? (Date.now() - t0) / 1000 : 0
}
