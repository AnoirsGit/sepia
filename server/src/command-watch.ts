// Сторож шага-команды (шаг 9а): маленький процесс между воркером и программой шага.
//
// Зачем он. Дочерний процесс не умирает вместе с родителем: убили воркер `kill -9` — программа продолжила бы
// считать на карте, и следующий воркер запустил бы рядом вторую (дубль и нехватка памяти). Надеяться, что чужая
// программа сама заметит смерть родителя, нельзя. Поэтому между ними — сторож, и держится он на одном факте ядра:
// у воркера открыт конец трубы, подключённой к stdin сторожа. Воркер умер как угодно (даже SIGKILL) — ядро закрывает
// его концы, сторож читает «конец файла» и гасит всю группу процессов программы.
//
// Порядок жизни (воркер запускает: `node command-watch.ts <папка шага>`, в новой группе процессов):
//   1. записать свой pid в `pid` (он же номер группы: сторож — её лидер);
//   2. ждать от воркера «go» по stdin. Конец трубы раньше «go» — воркер умер, не успев записать запуск: программу
//      не запускаем вовсе, пишем `done.json` с `abandoned`;
//   2б. взять общий замок карты и под ним дождаться её отдыха (шаг 9д) — это время не считается и не списывается;
//   3. запустить программу (`job.json` → argv, без оболочки) в той же группе, вывод — в `log.txt`;
//   4. программа вышла → `done.json` (код, сигнал, стенные секунды) атомарной переименовкой → SIGKILL остатку
//      группы (внуки программы, которых она бросила) — вместе с собой;
//   5. конец трубы посреди счёта → `abandoned`: SIGTERM группе, через `killAfterMs` — SIGKILL.
//
// SIGTERM самому сторожу, пока программа идёт, ничего не делает: «Стоп» воркер шлёт всей группе, программа выходит, а сторож дописывает
// итог. Не вышла за срок отмены — воркер шлёт группе SIGKILL, и итог пишет уже сам воркер.
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { coolFor, restAfter, type DutyFiles } from './duty.ts'

/** job.json: `cwd` и `env` — у команды клиента (шаг 9д); без них — папка попытки и окружение воркера. */
interface Job { argv: string[]; killAfterMs: number; cwd?: string; env?: Record<string, string>; marks?: Record<string, string>; lock?: string | null; duty?: DutyFiles | null }

const dir = process.argv[2]!
const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')) as Job
// Номер процесса имеет смысл только в эту загрузку ПК: после перезагрузки тот же номер — уже чужой процесс.
try { writeFileSync(join(dir, 'boot'), readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()) } catch { /* не Linux */ }
writeFileSync(join(dir, 'pid'), String(process.pid))

let child: ChildProcess | null = null
let startedAt = 0
let abandoned = false
let finished = false
let going = false

// «Стоп» воркер шлёт всей группе. Программа идёт — выходит она, а сторож дописывает итог; ещё не пошла — ждать нечего.
process.on('SIGTERM', () => { if (!child) finish(null, 'SIGTERM') })

/** Итог одной записью: сначала во временный файл, потом rename — читатель видит либо ничего, либо весь итог. */
function writeDone(rec: Record<string, unknown>): void {
  const tmp = join(dir, 'done.json.tmp')
  writeFileSync(tmp, JSON.stringify(rec))
  renameSync(tmp, join(dir, 'done.json'))
}

/** Что происходит до итога — построчно, для воркера: он перекладывает строки в события прогона. */
const phase = (name: string, more: Record<string, unknown> = {}) => appendFileSync(join(dir, 'phases.jsonl'), `${JSON.stringify({ phase: name, at: Date.now(), ...more })}\n`)

/** Записать итог и погасить всё, что осталось в группе (внуков), вместе с собой. Второй раз — ничего. */
function finish(code: number | null, signal: string | null, error?: string): void {
  if (finished) return
  finished = true
  const endedAt = Date.now()
  const seconds = startedAt ? (endedAt - startedAt) / 1000 : 0
  // Отдых — до выхода, то есть ещё под общим замком: следующий, кто его возьмёт, уже увидит «не раньше».
  if (seconds && job.duty) restAfter(job.duty, seconds, endedAt)
  writeDone({ code, signal, startedAt, endedAt, seconds, ...(abandoned ? { abandoned: true } : {}), ...(error ? { error } : {}) })
  try { process.kill(-process.pid, 'SIGKILL') } catch { /* группы уже нет */ }
  process.exit(0)
}

/**
 * Общий замок карты (шаг 9д). `flock(1)` берёт замок на наш открытый файл (дескриптор 3) и выходит, а замок остаётся: он
 * держится за открытый файл, а тот закроется вместе со сторожем — как бы сторож ни умер.
 */
async function takeLock(path: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'a')
  const flock = (...how: string[]) => new Promise<number | null>((r) => {
    const p = spawn('flock', [...how, '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
    p.once('error', (e) => finish(null, null, `общий замок карты: ${e.message}`))
    p.once('exit', (code) => r(code))
  })
  if ((await flock('-x', '-n')) === 0) return
  phase('lock', { reason: `жду общий замок карты: её держит программа мимо очереди (${path})` })
  if ((await flock('-x')) !== 0) finish(null, null, 'общий замок карты: flock не взял его')
}

async function start(): Promise<void> {
  going = true
  if (job.lock) await takeLock(job.lock)
  if (job.duty && !finished) {
    const paused = await coolFor(job.duty, { halt: () => finished, waiting: (reason) => phase('cooling', { reason }) })
    if (paused && !finished) phase('cooled', { pauseSeconds: Math.round(paused * 10) / 10 })
  }
  if (finished) return
  const log = openSync(join(dir, 'log.txt'), 'a')
  startedAt = Date.now()
  child = spawn(job.argv[0]!, job.argv.slice(1), { cwd: job.cwd ?? dir, env: { ...(job.env ?? process.env), ...job.marks }, stdio: ['ignore', log, log] })
  child.once('error', (e) => finish(null, null, e.message)) // программы нет или не запускается
  child.once('exit', (code, signal) => finish(code, signal))
  phase('started')
}

function abandon(): void {
  if (abandoned || finished) return
  abandoned = true
  if (!child) { finish(null, null); return } // «go» не пришло или ещё ждали замок и отдых: программа не запускалась
  try { process.kill(-process.pid, 'SIGTERM') } catch { /* уже никого */ }
  setTimeout(() => finish(null, 'SIGKILL'), job.killAfterMs)
}

let heard = ''
process.stdin.on('data', (b: Buffer) => {
  heard += b.toString()
  if (!going && !abandoned && heard.includes('go')) start().catch((e: Error) => finish(null, null, e.message))
})
process.stdin.on('end', abandon)
process.stdin.on('close', abandon)
process.stdin.on('error', abandon)
