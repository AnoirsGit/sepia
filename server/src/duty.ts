// Регулятор карты (шаг 9д): карта работает не больше `GPU_DUTY` процентов времени и не горячее `GPU_TEMP_MAX`.
//
// Способ — паузы между работами, а не вмешательство в идущую: после работы длиной t карта отдыхает t·(100−D)/D.
// Отдых общий на машину: кто закончил, пишет «не раньше такого-то времени» в файл, а кто начинает — ждёт. Будь пауза
// личной, её тут же заняла бы соседняя программа, и карта осталась бы занятой на все сто.
//
// Договор с программами мимо sepia — два файла: настройка (`GPU_DUTY=80`, `GPU_TEMP_MAX=75`) и отдых (одно число: секунды
// epoch, можно с дробью; пишут его под `<файл отдыха>.lock`, большее из двух). 100 % выключают регулятор целиком. Модуль без зависимостей: его зовёт и сторож команды — отдельный маленький процесс.
import { execFile, spawn, spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
    const m = [...text.matchAll(new RegExp(`^\\s*(?:export\\s+)?${name}[ \\t]*=[ \\t]*["']?([^"'#\\s]*)["']?[ \\t]*(?:#.*)?$`, 'gm'))].at(-1)
    const n = m && /^\d{1,3}$/.test(m[1]!) ? Number(m[1]) : NaN // «1e2» и «0x50» — не числа: соседи по карте прочтут их так же
    return n >= min && n <= max ? n : d
  }
  return { duty: num('GPU_DUTY', 1, 100, DEFAULT.duty), tempMax: num('GPU_TEMP_MAX', 50, 100, DEFAULT.tempMax) }
}

export const restMs = (seconds: number, duty: number): number => Math.round((seconds * 1000 * (100 - duty)) / duty)

/** До какого времени карта отдыхает, мс. Файла нет, в нём не число или срок дальше суток — 0: испорченный файл карту не держит. */
export function cooldownUntil(file: string, now = Date.now()): number {
  let n = NaN
  try { n = Number(readFileSync(file, 'utf8').trim().replace(',', '.')) } catch { /* отдыха нет */ }
  return n > 0 && n * 1000 < now + 86_400_000 ? n * 1000 : 0
}

/**
 * Карта отработала `seconds` — записать общий отдых. Большее из двух времён: короткая работа не отменяет отдыха после
 * длинной. Запись — переименованием: читатель видит либо прежнее число, либо новое.
 */
export function restAfter(f: DutyFiles, seconds: number, now = Date.now()): void {
  const until = now + restMs(seconds, readDuty(f.settings).duty)
  if (until <= now) return
  const tmp = `${f.cooldown}.${process.pid}.tmp`
  let lock: number | null = null
  try {
    mkdirSync(dirname(f.cooldown), { recursive: true })
    // «Прочитать, сравнить, записать» — под замком: двое закончили разом, и короткий отдых затёр бы длинный.
    lock = openSync(`${f.cooldown}.lock`, 'a')
    spawnSync('flock', ['-w', '5', '3'], { stdio: ['ignore', 'ignore', 'ignore', lock] })
    if (until <= cooldownUntil(f.cooldown, now)) return
    writeFileSync(tmp, `${(until / 1000).toFixed(3)}\n`)
    renameSync(tmp, f.cooldown)
  } catch { /* отдых не записался — работа всё равно сделана, ронять её итог из-за этого нельзя */ } finally { if (lock !== null) closeSync(lock) }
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
  const off = () => readDuty(f.settings).duty === 100 // спрашиваем и во время ожидания: владелец мог выключить регулятор
  if (off()) return 0
  const poll = o.pollMs ?? 500
  const t0 = Date.now()
  let waited = false
  const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
  for (let told = false; !o.halt() && !off();) {
    const left = cooldownUntil(f.cooldown) - Date.now() // читаем каждый круг: отдых могли продлить
    if (left <= 0) break
    if (!told) { told = waited = true; await o.waiting?.(`карта отдыхает ещё ${Math.ceil(left / 1000)} с: работает не больше ${readDuty(f.settings).duty} % времени`) }
    await nap(Math.min(left, poll))
  }
  const { tempMax } = readDuty(f.settings)
  let t = o.halt() || off() ? null : await temperature(f.smi)
  if (t !== null && t > tempMax) {
    waited = true
    await o.waiting?.(`карта горячая: ${t} °C — жду, пока остынет до ${tempMax - HYSTERESIS}`)
    while (t !== null && t > tempMax - HYSTERESIS && !o.halt() && !off()) {
      for (const end = Date.now() + poll * 6; Date.now() < end && !o.halt() && !off();) await nap(Math.min(poll, end - Date.now()))
      t = await temperature(f.smi)
    }
  }
  return waited ? (Date.now() - t0) / 1000 : 0
}

/**
 * Общий замок карты с программами мимо очереди. `flock(1)` берёт замок на наш открытый файл (дескриптор 3) и выходит, а
 * замок остаётся: он держится за открытый файл и отпускается, когда тот закроют, — в том числе смертью процесса.
 * Возвращает дескриптор (отпустить — `closeSync`); null — прервали.
 */
export async function takeLock(path: string, o: { halt: () => boolean; waiting: (reason: string) => void | Promise<void> }): Promise<number | null> {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'a')
  const flock = (...how: string[]) => new Promise<number | null>((ok, no) => {
    const p = spawn('flock', [...how, '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
    const watch = setInterval(() => { if (o.halt()) p.kill() }, 100)
    p.once('error', (e) => { clearInterval(watch); no(new Error(`общий замок карты: ${e.message}`)) })
    p.once('exit', (code) => { clearInterval(watch); ok(code) })
  })
  let mine = false
  try {
    if ((await flock('-x', '-n')) !== 0) {
      await o.waiting(`жду общий замок карты: её держит программа мимо очереди (${path})`)
      const code = o.halt() ? null : await flock('-x')
      if (o.halt()) return null
      if (code !== 0) throw new Error('общий замок карты: flock не взял его')
    }
    mine = true
    return fd
  } finally { if (!mine) closeSync(fd) }
}
