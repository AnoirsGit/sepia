// Исполнитель «команда» (шаг 9а), сторона воркера: папки попыток, запуск сторожа, группа процессов, итог попытки.
// Базы здесь нет — только процессы и файлы; как это ложится в журнал шагов, решает execute.ts.
//
// Попытка шага — папка `<dataDir>/work/<run>/<seq>-<n>`, где n — номер отправки (`steps.submissions`). Своя папка на
// каждую попытку: результат брошенной попытки никогда не спутать с результатом следующей. В ней:
//   job.json  — что запускать (argv уже с подстановками) и значения параметров; пишет воркер ДО запуска;
//   pid       — номер сторожа = номер группы процессов; пишет сторож первым делом;
//   stop.json — почему воркер гасит попытку (`cancel` или `deadline`); пишет воркер ДО сигнала;
//   done.json — итог попытки (код, сигнал, стенные секунды, `abandoned`); пишет сторож атомарно;
//   phases.jsonl — что было до итога: ждём замок, карта отдыхает, программа пошла (шаг 9д); пишет сторож;
//   boot      — в какую загрузку ПК сторож жил: номер группы имеет смысл только в неё;
//   out/      — результат программы; log.txt — её вывод.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CommandRunner, LogChunk } from '../../shared/types.ts'
import { ARGV_SLOT } from './pipelines.ts'

const WATCH = new URL('./command-watch.ts', import.meta.url).pathname

/** Номер задачи у исполнителя «команда» — как `prompt_id` у ComfyUI: из ключа шага и номера отправки. */
export const commandJobId = (stepKey: string, n: number): string => `cmd:${stepKey}:${n}`

export const attemptDir = (dataDir: string, runId: string, seq: number, n: number): string => join(dataDir, 'work', runId, `${seq}-${n}`)

/** Итог попытки, как его записал сторож (или воркер, если сторожа пришлось убить). */
export interface Done { code: number | null; signal: string | null; seconds: number; abandoned?: boolean; error?: string }

export function readDone(dir: string): Done | null {
  try { return JSON.parse(readFileSync(join(dir, 'done.json'), 'utf8')) as Done } catch { return null }
}
export function readStop(dir: string): 'cancel' | 'deadline' | null {
  try { return (JSON.parse(readFileSync(join(dir, 'stop.json'), 'utf8')) as { reason: 'cancel' | 'deadline' }).reason } catch { return null }
}
export function readPid(dir: string): number | null {
  try { const n = Number(readFileSync(join(dir, 'pid'), 'utf8')); return Number.isInteger(n) && n > 1 ? n : null } catch { return null }
}

/**
 * Та же ли загрузка ПК, в которую жил сторож (шаг 9д). Нет — его процессов точно нет, а номер группы мог достаться
 * чужой программе: ждать и гасить её нельзя. Файла нет (прежние попытки, не Linux) — считаем, что та же.
 */
export function sameBoot(dir: string): boolean {
  try { return readFileSync(join(dir, 'boot'), 'utf8') === readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() } catch { return true }
}

/**
 * Достался ли номер группы чужой программе в ту же загрузку: воркера не было долго, номера пошли по кругу. Пока в группе
 * есть хоть один наш процесс, ядро её номер никому не отдаёт, поэтому чужая она, только если сам её лидер — не сторож
 * этой папки. Лидера нет, он зомби или нет /proc — считаем группу своей.
 */
export function takenByStranger(pgid: number, dir: string): boolean {
  let argv: string[]
  try { argv = readFileSync(`/proc/${pgid}/cmdline`, 'utf8').split('\0') } catch { return false }
  return argv[0] !== '' && !argv.includes(dir)
}

export interface Phase { phase: 'lock' | 'cooling' | 'cooled' | 'started'; at: number; reason?: string; pauseSeconds?: number }
/** Что сторож успел записать; недописанная последняя строка — на следующий раз. */
export function readPhases(dir: string): Phase[] {
  try {
    return readFileSync(join(dir, 'phases.jsonl'), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as Phase)
  } catch { return [] }
}

const LOG_CHUNK = 64 * 1024
/**
 * Кусок вывода программы с байта `from` (шаг 9д). Буква на границе куска не режется: её начало остаётся следующему.
 * null — вывода нет. `done` — итог есть и дочитано до конца.
 */
export async function readLogChunk(dir: string, from: number): Promise<Omit<LogChunk, 'attempt'> | null> {
  const over = readDone(dir) !== null // до размера: иначе последние строки, дописанные между двумя чтениями, пропали бы
  let f
  try { f = await open(join(dir, 'log.txt'), 'r') } catch { return null }
  try {
    const { size } = await f.stat()
    if (from > size) from = 0
    const buf = Buffer.alloc(Math.min(LOG_CHUNK, size - from))
    const { bytesRead } = await f.read(buf, 0, buf.length, from)
    let end = bytesRead
    if (from + end < size || !over) {
      let lead = end - 1 // начало последней буквы: байты продолжения в UTF-8 — 10xxxxxx
      while (lead > 0 && lead > end - 4 && (buf[lead]! & 0xc0) === 0x80) lead--
      const b = buf[lead] ?? 0
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
      if (lead + need > end && (lead > 0 || !over)) end = Math.max(lead, 0)
    }
    const next = from + end
    return { from, next, size, done: over && next === size, text: buf.subarray(0, end).toString('utf8') }
  } finally { await f.close() }
}

/** Жив ли кто-нибудь в группе. `kill(-pgid, 0)` сигнала не шлёт, только спрашивает ядро. EPERM — есть, но не наш: жив. */
export function groupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
export function signalGroup(pgid: number, sig: NodeJS.Signals): void {
  try { process.kill(-pgid, sig) } catch { /* группы уже нет */ }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Ждать, пока группа опустеет; true — опустела за `ms`. */
export async function groupGone(pgid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (groupAlive(pgid)) {
    if (Date.now() >= until) return false
    await sleep(50)
  }
  return true
}

/**
 * Погасить группу: SIGTERM, ждать `graceMs`, потом SIGKILL. Только по номеру группы из папки этой попытки —
 * чужие процессы на ПК так не задеть (правило 8 в словах команды). `beforeKill` — последнее дело до SIGKILL: он убьёт и
 * сторожа, а с ним отпустится общий замок карты.
 */
export async function stopGroup(pgid: number, graceMs: number, beforeKill?: () => void): Promise<void> {
  signalGroup(pgid, 'SIGTERM')
  if (await groupGone(pgid, graceMs)) return
  beforeKill?.()
  signalGroup(pgid, 'SIGKILL')
  await groupGone(pgid, 5000)
}

/**
 * Подставить значения в argv. Каждый элемент остаётся одним аргументом: пробелы, `;` и кавычки в значении — просто
 * символы, оболочки нет. Подстановка за один проход: `{…}` внутри значения не раскрывается второй раз.
 */
export function argvFor(runner: CommandRunner, values: Record<string, string | number>, dirs: { out: string; job: string; work: string }): string[] {
  return runner.argv.map((a) => a.replace(ARGV_SLOT, (_, slot: string) => {
    if (slot === 'out' || slot === 'job' || slot === 'work') return dirs[slot]
    const v = values[slot.slice('param:'.length)]
    return v === undefined ? '' : String(v)
  }))
}

/** Положить job.json и создать out/ — до запуска: сторож читает job.json сам, аргументы через воркер не идут. */
export async function prepareAttempt(dir: string, job: { argv: string[]; killAfterMs: number } & Record<string, unknown>): Promise<void> {
  await mkdir(join(dir, 'out'), { recursive: true })
  await writeFile(join(dir, 'job.json'), JSON.stringify(job, null, 2), { mode: 0o600 }) // в нём значения переменных команды
}

export interface Launched {
  watcher: ChildProcess
  pgid: number
  /** Сторож вышел (сам или убит). */
  exited: () => boolean
  /** Отпустить попытку: закрыть трубу. Для сторожа это то же, что смерть воркера, — он погасит группу сам. */
  abandon: () => void
}

/**
 * Запустить сторожа в новой группе процессов (`detached` = setsid: сторож — лидер, его pid — номер группы) с трубой
 * на stdin. Программа ещё не идёт: она стартует по `go()`, когда воркер записал, что попытка начата.
 */
export function launchWatcher(dir: string): Launched & { go: () => void } {
  const watcher = spawn(process.execPath, [WATCH, dir], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
  let done = false
  watcher.once('exit', () => { done = true })
  watcher.once('error', () => { done = true })
  watcher.stdin!.on('error', () => {}) // сторож уже вышел — писать в трубу некуда, это не ошибка воркера
  return {
    watcher,
    pgid: watcher.pid!,
    exited: () => done,
    go: () => { watcher.stdin!.write('go\n') },
    abandon: () => { watcher.stdin!.end() },
  }
}

/** Файл результата в out/: первый по имени с нужным расширением; нет — null. */
export function outputOf(dir: string, ext: string): string | null {
  const out = join(dir, 'out')
  if (!existsSync(out)) return null
  const f = readdirSync(out).filter((n) => n.toLowerCase().endsWith(`.${ext}`)).sort()[0]
  return f ? join(out, f) : null
}

/** Хвост вывода программы — в причину упавшего шага: человек видит, что она сказала перед смертью. */
export function logTail(dir: string, max = 400): string {
  try { const s = readFileSync(join(dir, 'log.txt'), 'utf8').trim(); return s.length > max ? `…${s.slice(-max)}` : s } catch { return '' }
}
