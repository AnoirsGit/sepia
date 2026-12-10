// Подделка-программа для исполнителя «команда» (шаг 9а) — то же, что `fakegen` для ComfyUI: карты не трогает.
// Ведёт себя по аргументам, как настоящая программа шага (синтез речи, языковая модель) могла бы:
//
//   --in <файл> --out <папка>   вход и папка результата: результат — копия входа (картинка) в out/result.png
//   --ms N                      сколько «считать» до результата
//   --mode ok|fail|hang|deaf    ok — результат и код 0; fail — код 3 и строка в stderr; hang — виснет, но
//                               на SIGTERM выходит; deaf — виснет и SIGTERM не слушает (гасит только SIGKILL)
//   --child                     запустить внука, который сам не выходит: брошенный процесс, если группу не погасить
//
// В свою рабочую папку (cwd) пишет номера своих процессов (`fake-pids.txt`) и аргументы, как их получил
// (`fake-argv.json`): по ним тест проверяет, что сирот нет и что аргументы пришли без оболочки.
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }

writeFileSync('fake-argv.json', JSON.stringify(args))
appendFileSync('fake-pids.txt', `${process.pid}\n`)

if (args.includes('--child')) {
  // Внук в той же группе процессов: сам никогда не выйдет. Его pid — туда же, тест проверит, что и его погасили.
  const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  appendFileSync('fake-pids.txt', `${g.pid}\n`)
}

const mode = arg('--mode') ?? 'ok'
const ms = Number(arg('--ms') ?? 0)
const hold = () => setInterval(() => {}, 1000)

if (mode === 'deaf') {
  process.on('SIGTERM', () => {}) // не слушает просьбу выйти
  hold()
} else if (mode === 'hang') {
  hold()
} else {
  setTimeout(() => {
    if (mode === 'fail') {
      process.stderr.write('подделка: упала нарочно\n')
      process.exit(3)
    }
    const out = arg('--out')!
    mkdirSync(out, { recursive: true })
    copyFileSync(arg('--in')!, join(out, 'result.png'))
    process.exit(0)
  }, ms)
}
