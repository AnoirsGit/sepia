// Подделка команды клиента (шаг 9д): карты не трогает. Пишет в папку `--dir`, что получила, и ведёт себя по аргументам.
//   --dir <папка>   сюда: pids.txt (номер процесса), seen-<попытка>.json (argv, cwd, окружение)
//   --ms N          сколько «считать»; каждые 50 мс — строка в stdout
//   --code N        с каким кодом выйти
//   --child         внук, который сам не выходит
//   --away          внук в своей группе процессов (так запускают браузер многие программы): сигнал группе его не задевает
//   --deaf          SIGTERM не слушает
import { appendFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (n: string) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1] }
const dir = arg('--dir')!
appendFileSync(join(dir, 'pids.txt'), `${process.pid}\n`)
writeFileSync(join(dir, `seen-${process.env.SEPIA_ATTEMPT}.json`), JSON.stringify({ args, cwd: process.cwd(), env: process.env, at: Date.now() }))
if (args.includes('--child')) appendFileSync(join(dir, 'pids.txt'), `${spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid}\n`)
if (args.includes('--away')) {
  const away = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
  appendFileSync(join(dir, 'pids.txt'), `${away.pid}\n`)
}
if (args.includes('--deaf')) process.on('SIGTERM', () => {})
console.log(`попытка ${process.env.SEPIA_ATTEMPT}: пошла`)
console.error('строка в stderr')
const tick = setInterval(() => console.log('тик'), 50)
setTimeout(() => { clearInterval(tick); console.log('всё'); process.exit(Number(arg('--code') ?? 0)) }, Number(arg('--ms') ?? 0))
