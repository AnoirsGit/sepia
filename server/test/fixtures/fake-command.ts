// Подделка-программа для исполнителя «команда» (шаг 9а) — то же, что `fakegen` для ComfyUI: карты не трогает.
// Ведёт себя по аргументам, как настоящая программа шага (синтез речи, языковая модель) могла бы:
//
//   --in <файл> --out <папка>   вход и папка результата: результат — копия входа (картинка) в out/result.png
//   --ms N                      сколько «считать» до результата
//   --mode ok|fail|hang|deaf    ok — результат и код 0; fail — код 3 и строка в stderr; hang — виснет, но
//                               на SIGTERM выходит; deaf — виснет и SIGTERM не слушает (гасит только SIGKILL)
//   --child                     запустить внука, который сам не выходит: брошенный процесс, если группу не погасить
//   --text <строка> --wav <файл>  шаг 9б: вместо копии входа — WAV тишины, 0,1 с на каждый знак строки (8 кГц, моно):
//                               длину результата тест знает заранее, по самой строке
//   --text <строка> --txt <файл>  шаг 9б: текст на выходе — «эхо: <строка>»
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
    const text = arg('--text') ?? ''
    const wav = arg('--wav')
    const txt = arg('--txt')
    if (wav) writeFileSync(wav, silence([...text].length * 800)) // 800 отсчётов при 8 кГц = 0,1 с
    else if (txt) writeFileSync(txt, `эхо: ${text}`)
    else {
      const out = arg('--out')!
      mkdirSync(out, { recursive: true })
      copyFileSync(arg('--in')!, join(out, 'result.png'))
    }
    process.exit(0)
  }, ms)
}

/** WAV тишины: заголовок RIFF на 44 байта и `samples` нулевых отсчётов по 16 бит, 8000 Гц, один канал. */
function silence(samples: number): Buffer {
  const data = samples * 2
  const b = Buffer.alloc(44 + data)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'latin1')
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20) // PCM
  b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(data, 40)
  return b
}
