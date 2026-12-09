// Кирпичи — готовые сцены вместо карточки: «терминал» печатает настоящий лог, «счётчик» считает задачи и картинки;
// схема, сравнение, шаги, итог, вопрос и код разбираются в scenes.ts, а сюда приходят через parseBrick.
// Здесь только чистый расчёт без React и без `node:` — его зовут и разбор (проверка формата), и кадр в браузере,
// и тесты. Рисует src/remotion/Bricks.tsx. Формат содержимого — docs/video-bricks.md.
import type { Brick, CodeBlock, CounterBrick, LogLine, ParseBrick, TerminalBrick } from '../contract.ts'
import { SCENE_KINDS, parseSceneBrick } from './scenes.ts'

/** Язык блока кода, с которого начинается вызов кирпича: ```кирпич терминал … */
export const BRICK_LANG = 'кирпич'
const KINDS = ['терминал', 'счётчик', ...SCENE_KINDS] as const

export const isBrick = (block: CodeBlock) => block.lang !== null && block.lang.split(/\s+/)[0] === BRICK_LANG

// ───────────────────────────── терминал ─────────────────────────────

// Метка времени в начале строки: `12:03:04`, `12:03:04.512`, `[12:03:04]`, `2026-12-17 12:03:04`,
// `2026-12-17T12:03:04.512Z`. После метки — пробел или конец строки: иначе `12:03:04abc` — это текст, а не метка.
const STAMP = /^\[?(?:(\d{4})-(\d{2})-(\d{2})[T ])?(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d+))?(?:Z|[+-]\d{2}:?\d{2})?\]?(?=\s|$)\s?/

function parseLog(text: string): LogLine[] {
  const lines: LogLine[] = []
  let first: number | null = null
  let previous: number | null = null
  let base = 0 // начало суток последней даты в логе, в секундах; у строк без даты время считается от него
  for (const raw of text.split('\n')) {
    const match = STAMP.exec(raw)
    if (match === null) {
      lines.push({ seconds: null, stamp: null, text: raw, command: raw.startsWith('$ ') })
      continue
    }
    const [, year, month, day, h, m, s, fraction] = match
    let seconds = Number(h) * 3600 + Number(m) * 60 + Number(s) + (fraction ? Number(`0.${fraction}`) : 0)
    if (year !== undefined) base = Date.UTC(Number(year), Number(month) - 1, Number(day)) / 1000
    // Строка без даты на полсуток раньше предыдущей — лог перешёл через полночь: 23:59:59 → 00:00:01.
    else if (previous !== null && seconds + base < previous - 12 * 3600) base += 86400
    seconds += base
    first ??= seconds
    previous = seconds
    const rest = raw.slice(match[0].length)
    lines.push({
      seconds: seconds - first,
      stamp: `${h.padStart(2, '0')}:${m}:${s}`,
      text: rest,
      command: rest.startsWith('$ '),
    })
  }
  return lines
}

function parseTerminal(block: CodeBlock): TerminalBrick {
  const title = block.lang!.split(/\s+/).slice(2).join(' ')
  const lines = parseLog(block.text)
  if (lines.every((line) => line.text.trim() === '' && line.stamp === null)) throw new Error('кирпич терминал: пустой лог')
  // Метки, идущие назад, — признак склеенных логов двух машин или ручной правки: порядок показа станет враньём.
  let last = -Infinity
  lines.forEach((line, i) => {
    if (line.seconds === null) return
    if (line.seconds < last) throw new Error(`кирпич терминал: строка ${i + 1}: время идёт назад (${line.stamp})`)
    last = line.seconds
  })
  return { kind: 'терминал', title: title === '' ? null : title, lines }
}

/** Когда показать строки лога: кадр, к которому строка видна целиком, и кадр, с которого её начинают набирать. */
export interface LogSchedule {
  at: number[]
  typeFrom: number[] // у вывода совпадает с `at`; у команды `$ …` — раньше: буквы появляются по одной
}

const TYPE_CHARS_PER_SECOND = 25

/**
 * Расписание строк лога в кадрах сцены. Лог идёт в окне [0,6 с; 85 % голоса]: в начале зритель успевает увидеть
 * пустой терминал, в конце — дочитать последнюю строку под голос.
 *
 * Паузы берутся из меток времени, но сжимаются: настоящий лог бывает «двадцать строк за секунду, потом минута
 * тишины», и пропорциональный показ дал бы вспышку и пустой экран. Поэтому каждая пауза — не короче четверти
 * обычной и не длиннее трёх обычных. Обычная пауза — медиана, а не среднее: минута тишины раздувает среднее, а
 * медиану нет. Строки без метки (команды из другого окна) встают сразу за предыдущей. Меток нет вовсе — строки
 * идут равномерно. Команде пауза перед ней нужна не меньше обычной: её набирают по буквам.
 */
export function scheduleLog(lines: LogLine[], frames: number, fps: number): LogSchedule {
  const timed = lines.some((line) => line.seconds !== null)
  // Время каждой строки: своя метка, иначе метка предыдущей (до первой метки — сама первая метка).
  const firstStamp = lines.find((line) => line.seconds !== null)?.seconds ?? 0
  let carry = firstStamp
  const times = lines.map((line, i) => {
    if (!timed) return i
    if (line.seconds !== null) carry = line.seconds
    return carry
  })
  const gaps = times.map((t, i) => (i === 0 ? 0 : t - times[i - 1]))
  const positive = gaps.filter((g) => g > 0).sort((a, b) => a - b)
  const usual = positive.length > 0 ? positive[Math.floor(positive.length / 2)] : 1
  const weights = gaps.map((g, i) => {
    if (i === 0) return 0
    const clamped = Math.min(3 * usual, Math.max(0.25 * usual, g))
    return lines[i].command ? Math.max(usual, clamped) : clamped
  })
  const total = weights.reduce((a, b) => a + b, 0)

  const start = Math.round(0.6 * fps)
  const end = Math.max(start, Math.floor(0.85 * frames))
  const at: number[] = []
  let sum = 0
  weights.forEach((w) => {
    sum += w
    at.push(Math.round(total === 0 ? start : start + ((end - start) * sum) / total))
  })
  const typeFrom = at.map((frame, i) => {
    if (!lines[i].command) return frame
    const wanted = Math.ceil((lines[i].text.length / TYPE_CHARS_PER_SECOND) * fps)
    const room = i === 0 ? frame : Math.floor((frame - at[i - 1]) * 0.8)
    return frame - Math.max(0, Math.min(wanted, room))
  })
  return { at, typeFrom }
}

// ───────────────────────────── счётчик ─────────────────────────────

// Строки содержимого: «подпись: число» — сначала отправленные, потом картинки; «сбой: N метка»; «итог: текст».
const COUNT_LINE = /^(.+?):\s*(\d+)$/
const FAILURE_LINE = /^сбой:\s*(\d+)(?:\s+(.+))?$/
const RESULT_LINE = /^итог:\s*(.+)$/

function parseCounter(block: CodeBlock): CounterBrick {
  const fail = (message: string): never => {
    throw new Error(`кирпич счётчик: ${message}`)
  }
  const counts: { label: string; total: number }[] = []
  let failure: CounterBrick['failure'] = null
  let result: string | null = null
  block.text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (line === '') return
    const f = FAILURE_LINE.exec(line)
    const r = RESULT_LINE.exec(line)
    const c = COUNT_LINE.exec(line)
    if (f) failure = { after: Number(f[1]), label: f[2] ?? '' }
    else if (r) result = r[1]
    else if (c) counts.push({ label: c[1].trim(), total: Number(c[2]) })
    else fail(`строка ${i + 1} не по шаблону «подпись: число», «сбой: N подпись» или «итог: текст»: ${line}`)
  })
  if (counts.length !== 2) fail(`нужно ровно два числа — «отправлено на карту: N» и «картинок: N», а их ${counts.length}`)
  const [sent, images] = counts
  if (sent.total < images.total) fail(`отправлено ${sent.total} меньше, чем картинок ${images.total}: картинка без задачи не выходит`)
  const brick: CounterBrick = { kind: 'счётчик', sent, images, failure, result }
  const f = brick.failure
  if (f === null && sent.total !== images.total) fail('лишние задачи без сбоя: добавьте строку «сбой: N …»')
  if (f !== null && (f.after < 0 || f.after >= images.total)) fail(`сбой после ${f.after} картинок: нужно от 0 до ${images.total - 1}`)
  return brick
}

/** Событие счётчика: задача ушла на карту или картинка готова. `duplicate` — задачу отправили второй раз. */
export type CounterEvent = { kind: 'send'; duplicate: boolean } | { kind: 'done' } | { kind: 'kill' }

/**
 * Что происходило по порядку. До сбоя — «отправил, получил» на каждую картинку. Затем следующая задача уходит на
 * карту, и воркер убивают, пока она там. После перезапуска лишние отправки (sent − images) — это повторы задачи,
 * которая уже была на карте; потом её картинка и остальные «отправил, получил». Без лишних отправок картинку
 * задачи, бывшей на карте, воркер забирает без новой отправки — так выглядит исправленная версия.
 */
export function counterEvents(brick: CounterBrick): CounterEvent[] {
  const events: CounterEvent[] = []
  const pair = () => events.push({ kind: 'send', duplicate: false }, { kind: 'done' })
  if (brick.failure === null) {
    for (let k = 0; k < brick.images.total; k++) pair()
    return events
  }
  for (let k = 0; k < brick.failure.after; k++) pair()
  events.push({ kind: 'send', duplicate: false }, { kind: 'kill' })
  for (let k = 0; k < brick.sent.total - brick.images.total; k++) events.push({ kind: 'send', duplicate: true })
  events.push({ kind: 'done' })
  for (let k = brick.failure.after + 1; k < brick.images.total; k++) pair()
  return events
}

/** Состояние счётчика в кадре. */
export interface CounterState {
  sent: number
  duplicates: number // сколько из `sent` — повторы
  images: number
  killedAt: number | null // кадр сбоя, если он уже был; null — сбоя ещё нет или нет вообще
  finished: boolean // все события прошли: пора показать итог
}

// Пауза на сбое — столько же, сколько заняли бы шесть событий: зритель должен заметить, что всё встало.
const KILL_PAUSE = 6

/** Кадр каждого события: равномерно в окне [0,4 с; 80 % голоса], сбою — пауза после него. */
export function counterFrames(events: CounterEvent[], frames: number, fps: number): number[] {
  const slots: number[] = []
  let slot = 0
  events.forEach((event) => {
    slots.push(slot)
    slot += event.kind === 'kill' ? KILL_PAUSE : 1
  })
  const last = Math.max(1, slots[slots.length - 1] ?? 1)
  const start = Math.round(0.4 * fps)
  const end = Math.max(start, Math.floor(0.8 * frames))
  return slots.map((s) => Math.round(start + ((end - start) * s) / last))
}

export function counterAt(brick: CounterBrick, frame: number, frames: number, fps: number): CounterState {
  const events = counterEvents(brick)
  const at = counterFrames(events, frames, fps)
  const state: CounterState = { sent: 0, duplicates: 0, images: 0, killedAt: null, finished: false }
  events.forEach((event, i) => {
    if (at[i] > frame) return
    if (event.kind === 'send') {
      state.sent++
      if (event.duplicate) state.duplicates++
    } else if (event.kind === 'done') state.images++
    else state.killedAt = at[i]
  })
  state.finished = events.length === 0 || frame >= at[at.length - 1]
  return state
}

// ───────────────────────────── вызов ─────────────────────────────

export const parseBrick: ParseBrick = (block) => {
  if (!isBrick(block)) return null
  const kind = block.lang!.split(/\s+/)[1] ?? ''
  if (kind === 'терминал') return parseTerminal(block)
  if (kind === 'счётчик') return parseCounter(block)
  const scene = parseSceneBrick(kind, block)
  if (scene !== null) return scene
  throw new Error(`кирпич «${kind}» не знаю: есть ${KINDS.map((k) => `«${k}»`).join(', ')}`)
}

/** Кирпичи сцены по порядку. Блоки кода без кирпича сюда не попадают. */
export const sceneBricks = (code: CodeBlock[]): Brick[] => code.map(parseBrick).filter((brick): brick is Brick => brick !== null)
