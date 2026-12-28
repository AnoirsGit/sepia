// Подделка движка `film/` (шаг 10): договор тот же (film/CONTRACT.md), кадров нет. Зовут её так же, как настоящий:
//   node cli.ts render --job job.json --out папка
// Описание берёт из job.json — строкой в `params.film`, как его кладёт очередь. Без сцен — код 1 и по строке на ошибку
// в stderr; иначе — заглушка `video.mp4` и рядом то, что кладёт настоящий движок (srt, отчёт).
//
// Ведёт себя по полю `title`: «hang» — виснет вместе с внуком, но SIGTERM слушает; «deaf» — и SIGTERM не слушает;
// «abandon» — первая попытка виснет, вторая готова. Рядом с job.json пишет, что получила (`seen.json`) и свои процессы.
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
if (args[0] !== 'render' || !arg('--job') || !arg('--out')) { console.error('подделка: неверный вызов'); process.exit(2) }

const job = JSON.parse(readFileSync(arg('--job')!, 'utf8')) as { params: { film: string; format: string; quality: string } }
const film = JSON.parse(job.params.film) as { title?: string; scenes?: unknown[] }
writeFileSync('seen.json', JSON.stringify({ args, film, format: job.params.format, quality: job.params.quality, lock: process.env.SEPIA_GPU_LOCK ?? null }))
appendFileSync('pids.txt', `${process.pid}\n`)

const stuck = film.title === 'hang' || film.title === 'deaf' || (film.title === 'abandon' && process.env.SEPIA_ATTEMPT === '1')
if (stuck) {
  if (film.title === 'deaf') process.on('SIGTERM', () => {})
  appendFileSync('pids.txt', `${spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid}\n`)
  setInterval(() => {}, 1000)
} else if (!film.scenes?.length) {
  console.log('разбираю описание')
  console.error('scenes: нужна хотя бы одна сцена')
  console.error('ошибок в описании: 1')
  process.exit(1)
} else {
  const out = arg('--out')!
  await new Promise((r) => setTimeout(r, 150)) // чтобы было что мерить: секунды программы округляются до десятых
  writeFileSync(join(out, 'video.mp4'), `mp4-заглушка ${job.params.format} ${job.params.quality}`)
  writeFileSync(join(out, 'video.srt'), '')
  writeFileSync(join(out, 'report.json'), '{}')
}
