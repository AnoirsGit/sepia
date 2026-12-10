// Команда `npm run video:course -- <папка курса | урок.md …>` из корня репозитория: фильм-курс 16:9 с главами.
// Уроки собирает тот же makeVideo, что и `npm run video`; озвучка и профиль разбираются теми же функциями.
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { courseLessons, makeCourse, type CourseResult } from '../course.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { spawnRun } from '../run.ts'
import type { RunCommand } from '../contract.ts'
import { base, readProfile, readProvider, speechTools } from './make.ts'

const USAGE =
  'npm run video:course -- <папка курса | урок.md …> [--title «название»] [--cards] [--card-seconds 3] [--max-minutes 60] [--rebuild] ' +
  '[--lang ru] [--voice silence|qwen|espeech] [--qwen <настройки.json>] [--espeech <настройки.json>] [--align] [--video-profile youtube-16x9] [--concurrency 4] [--out data/video]'

/** «1:02:49» или «10:05» — как длину показывает плеер. */
export function clock(seconds: number): string {
  const s = Math.round(seconds)
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`
}

/** Название курса по умолчанию — заголовок mission.md в папке уроков до двоеточия, иначе имя папки. */
async function defaultTitle(folder: string): Promise<string> {
  const mission = await readFile(join(folder, 'mission.md'), 'utf8').catch(() => '')
  const heading = /^# (.+)$/m.exec(mission)?.[1]
  return heading ? heading.split(':')[0]!.trim() : basename(folder)
}

const STATUS = { built: 'собран', reused: 'готов, не пересобирался', skipped: 'пропущен' } as const

function report(result: CourseResult, maxSeconds: number | null) {
  for (const l of result.lessons) {
    const name = l.title ?? basename(l.file)
    const length = l.seconds === null ? '' : ` — ${clock(l.seconds)}`
    console.log(`${String(l.number).padStart(2, '0')}. ${name}: ${STATUS[l.status]}${length}${l.error ? ` (${l.error})` : ''}`)
  }
  console.log(`глав ${result.chapters.length}: ${result.chapters.map((ch) => `${clock(ch.start)} ${ch.title}`).join(' · ')}`)
  console.log(`фильм: ${result.filmFile} — ${clock(result.seconds)}`)
  if (result.overLimit && maxSeconds !== null) {
    console.log(`⚠ фильм длиннее предела ${clock(maxSeconds)} на ${clock(result.seconds - maxSeconds)}: убрать урок или резать на два фильма`)
  }
  const skipped = result.lessons.filter((l) => l.status === 'skipped').length
  if (skipped) console.log(`⚠ пропущено уроков: ${skipped} — их блок «Для видео» не разобрался, в фильме их нет`)
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      cards: { type: 'boolean', default: false },
      'card-seconds': { type: 'string', default: '3' },
      'max-minutes': { type: 'string', default: '60' },
      rebuild: { type: 'boolean', default: false },
      lang: { type: 'string', default: 'ru' },
      voice: { type: 'string', default: 'silence' },
      qwen: { type: 'string' },
      espeech: { type: 'string' },
      align: { type: 'boolean', default: false },
      'video-profile': { type: 'string', default: 'youtube-16x9' },
      concurrency: { type: 'string' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
    },
  })
  if (positionals.length === 0) throw new Error(`нужна папка курса или уроки: ${USAGE}`)
  // Записи живого голоса лежат у каждого урока своей папкой, а провайдер записи знает одну: курс записью пока не
  // собирается — сначала каждый урок `npm run video -- <урок.md> --voice recording`.
  if (values.voice === 'recording') throw new Error('курс записью голоса не собирается: озвучка silence, qwen или espeech')
  const maxMinutes = Number(values['max-minutes'])
  const cardSeconds = Number(values['card-seconds'])
  // 0 — без предела: «максимум на час» — просьба к этому курсу, а не закон для всех.
  if (!(maxMinutes >= 0)) throw new Error(`--max-minutes — минуты числом, а не «${values['max-minutes']}»`)
  if (!(cardSeconds > 0)) throw new Error(`--card-seconds — секунды больше нуля, а не «${values['card-seconds']}»`)

  const lessonFiles = await courseLessons(positionals.map((p) => resolve(base, p)))
  // Папка курса — папка первого урока: `agent-execution`. Фильм ложится рядом с папками его уроков.
  const folder = dirname(lessonFiles[0]!)
  const workRoot = resolve(base, values.out)
  const videoProfile = await readProfile(values['video-profile'])
  const maxSeconds = maxMinutes === 0 ? null : maxMinutes * 60

  // --concurrency: сколько кадров Remotion снимает параллельно. По умолчанию он берёт половину ядер; на машине, где
  // рендерят несколько курсов или идёт другая тяжёлая работа, это число стоит ограничить.
  const concurrency = values.concurrency
  if (concurrency !== undefined && !/^[1-9]\d*$/.test(concurrency)) throw new Error(`--concurrency — целое больше нуля, а не «${concurrency}»`)
  const run: RunCommand = (command, args, cwd) =>
    spawnRun(command, concurrency !== undefined && args.includes('remotion') ? [...args, `--concurrency=${concurrency}`] : args, cwd)

  const result = await makeCourse({
    lessonFiles,
    title: values.title ?? (await defaultTitle(folder)),
    outDir: join(workRoot, basename(folder), 'course'),
    make: {
      language: values.lang,
      provider: await readProvider(values.voice, values.qwen, values.espeech, ''),
      videoProfile,
      reelProfile: videoProfile, // рилс курсу не нужен (reel: null); поле обязательно в MakeRequest
      workRoot,
      align: values.align ? speechTools() : undefined,
    },
    cards: values.cards,
    cardSeconds,
    maxSeconds,
    rebuild: values.rebuild,
  }, { run })
  report(result, maxSeconds)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
