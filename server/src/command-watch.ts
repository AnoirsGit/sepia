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
//   3. запустить программу (`job.json` → argv, без оболочки) в той же группе, вывод — в `log.txt`;
//   4. программа вышла → `done.json` (код, сигнал, стенные секунды) атомарной переименовкой → SIGKILL остатку
//      группы (внуки программы, которых она бросила) — вместе с собой;
//   5. конец трубы посреди счёта → `abandoned`: SIGTERM группе, через `killAfterMs` — SIGKILL.
//
// SIGTERM самому сторожу ничего не делает: «Стоп» воркер шлёт всей группе, программа выходит, а сторож дописывает
// итог. Не вышла за срок отмены — воркер шлёт группе SIGKILL, и итог пишет уже сам воркер.
import { spawn, type ChildProcess } from 'node:child_process'
import { openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]!
const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')) as { argv: string[]; killAfterMs: number }
writeFileSync(join(dir, 'pid'), String(process.pid))
process.on('SIGTERM', () => {})

let child: ChildProcess | null = null
let startedAt = 0
let abandoned = false
let finished = false

/** Итог одной записью: сначала во временный файл, потом rename — читатель видит либо ничего, либо весь итог. */
function writeDone(rec: Record<string, unknown>): void {
  const tmp = join(dir, 'done.json.tmp')
  writeFileSync(tmp, JSON.stringify(rec))
  renameSync(tmp, join(dir, 'done.json'))
}

/** Записать итог и погасить всё, что осталось в группе (внуков), вместе с собой. Второй раз — ничего. */
function finish(code: number | null, signal: string | null, error?: string): void {
  if (finished) return
  finished = true
  const endedAt = Date.now()
  writeDone({ code, signal, startedAt, endedAt, seconds: startedAt ? (endedAt - startedAt) / 1000 : 0, ...(abandoned ? { abandoned: true } : {}), ...(error ? { error } : {}) })
  try { process.kill(-process.pid, 'SIGKILL') } catch { /* группы уже нет */ }
  process.exit(0)
}

function start(): void {
  const log = openSync(join(dir, 'log.txt'), 'a')
  startedAt = Date.now()
  child = spawn(job.argv[0]!, job.argv.slice(1), { cwd: dir, stdio: ['ignore', log, log] })
  child.once('error', (e) => finish(null, null, e.message)) // программы нет или не запускается
  child.once('exit', (code, signal) => finish(code, signal))
}

function abandon(): void {
  if (abandoned || finished) return
  abandoned = true
  if (!child) { finish(null, null); return } // «go» не пришло: программа не запускалась
  try { process.kill(-process.pid, 'SIGTERM') } catch { /* уже никого */ }
  setTimeout(() => finish(null, 'SIGKILL'), job.killAfterMs)
}

let heard = ''
process.stdin.on('data', (b: Buffer) => {
  heard += b.toString()
  if (!child && !abandoned && heard.includes('go')) start()
})
process.stdin.on('end', abandon)
process.stdin.on('close', abandon)
process.stdin.on('error', abandon)
