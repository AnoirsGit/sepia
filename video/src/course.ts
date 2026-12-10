// Фильм-курс из нескольких уроков: каждый урок — тем же makeVideo, что и `npm run video`, потом склейка ffmpeg
// без перекодирования, с главами «NN. название» и индексом в начале файла. Как `lantern-film.sh` у lantern, но
// с отметкой «готово» у каждого урока: перезапуск после падения не пересобирает то, что уже собрано, — идея sepia
// «без дублей после падений», только на уроках, а не на шагах прогона.
import { createHash } from 'node:crypto'
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { probeMedia } from './check/probe.ts'
import type { FilmProps, MakeRequest, MakeVideo, PlatformProfile, RunCommand } from './contract.ts'
import { LABELS } from './film/labels.ts'
import { renderFilm, VIDEO_DIR } from './film/render.ts'
import { makeVideo } from './make.ts'
import { parseVideoBlock } from './parse/block.ts'
import { spawnRun } from './run.ts'
import { silenceWav } from './voice/wav.ts'

export interface CourseRequest {
  lessonFiles: string[] // абсолютные пути, в порядке глав
  title: string // название фильма: метаданные mp4 и верх заставки
  outDir: string // куда фильм: `<workRoot>/<курс>/course`
  /** Всё для makeVideo, кроме урока. Рилс курсу не нужен, раскадровка — своя у каждого урока в его папке. */
  make: Omit<MakeRequest, 'lessonFile' | 'reel' | 'artFile'>
  cards: boolean // заставка-глава перед каждым уроком
  cardSeconds?: number // длина заставки; по умолчанию 3 с
  maxSeconds: number | null // длиннее — предупреждение (владелец просил «максимум на час»), не отказ
  rebuild?: boolean // собрать все уроки заново, даже если вход не менялся
}

export interface CourseLesson {
  number: number // номер в курсе с единицы; он же номер главы
  file: string
  title: string | null // название главы; null — урок не разобрался
  status: 'built' | 'reused' | 'skipped' // собран сейчас · взят готовый · пропущен (блок не разобрался)
  seconds: number | null
  error: string | null // почему пропущен
  videoFile: string | null
}

export interface Chapter {
  title: string // «01. Автомат состояний прогона»
  start: number // секунды от начала фильма
  end: number
}

export interface CourseResult {
  lessons: CourseLesson[]
  chapters: Chapter[]
  filmFile: string
  seconds: number
  overLimit: boolean
}

export interface CourseDeps {
  make?: MakeVideo
  run?: RunCommand // рендер урока и заставки, ffmpeg
  seconds?: (file: string) => Promise<number> // длина mp4; по умолчанию ffprobe
}

const exists = (file: string) => access(file).then(() => true, () => false)
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const pad = (n: number) => String(n).padStart(2, '0')

// Урок курса — файл `NN-имя.md`: так в атласе отличают уроки от mission.md, project.md и прочего в папке курса.
const LESSON_FILE = /^\d+-.+\.md$/

/** Папка — её уроки `NN-*.md` по номеру; файлы — как дал человек, в его порядке. */
export async function courseLessons(paths: string[]): Promise<string[]> {
  const files: string[] = []
  for (const path of paths) {
    if (!(await stat(path)).isDirectory()) {
      files.push(path)
      continue
    }
    const names = (await readdir(path)).filter((name) => LESSON_FILE.test(name))
    names.sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b))
    if (names.length === 0) throw new Error(`в папке ${path} нет уроков вида NN-имя.md`)
    files.push(...names.map((name) => join(path, name)))
  }
  return files
}

/**
 * Название главы — заголовок урока до двоеточия: «Повтор без дубля: ключ идемпотентности…» → «Повтор без дубля».
 * Первое название ролика из шапки — запасное: оно для обложки и кликов («Таймаут на платном запросе…»), а глава
 * в оглавлении должна называть тему.
 */
export function chapterTitle(markdown: string, fallback: string): string {
  const heading = /^# (.+)$/m.exec(markdown)?.[1]
  return heading ? heading.split(':')[0]!.trim() : fallback
}

/** Знаки `=`, `;`, `#`, `\` и перевод строки в FFMETADATA служебные — в значении они экранируются обратной чертой. */
const escapeMeta = (text: string) => text.replace(/[=;#\\\n]/g, (ch) => `\\${ch}`)

/** Файл метаданных ffmpeg: название фильма и главы в миллисекундах. */
export function ffmetadata(title: string, chapters: Chapter[]): string {
  const ms = (seconds: number) => Math.round(seconds * 1000)
  const blocks = chapters.map(
    (ch) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${ms(ch.start)}\nEND=${ms(ch.end)}\ntitle=${escapeMeta(ch.title)}\n`,
  )
  return `;FFMETADATA1\ntitle=${escapeMeta(title)}\n\n${blocks.join('\n')}`
}

/** Хэш файлов папки (без вложенных): картинки раскадровки. Нет папки — пустая строка. */
async function dirHash(dir: string): Promise<string> {
  if (!(await exists(dir))) return ''
  const parts: string[] = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile()) parts.push(`${entry.name}:${sha256(await readFile(join(dir, entry.name)))}`)
  }
  return sha256(parts.join('\n'))
}

/**
 * Ключ урока — всё, от чего зависит его ролик: текст урока, язык, озвучка и её настройки, профиль, выравнивание,
 * раскадровка с картинками и словарь (для синтеза). Код линии в ключ не входит нарочно:
 * иначе правка кода после падения на 4-м уроке пересобрала бы и первые три. Поменяли код и хотите увидеть его во
 * всех уроках — `--rebuild`.
 */
async function lessonKey(lessonSha: string, lessonDir: string, make: CourseRequest['make']): Promise<string> {
  const { language, provider, videoProfile, align } = make
  const lexicon = join(VIDEO_DIR, 'lexicon', `${language}.json`)
  return sha256(
    JSON.stringify({
      lesson: lessonSha,
      language,
      voice: { name: provider.name, settings: provider.settings },
      profile: videoProfile,
      align: align !== undefined,
      art: [await readFile(join(lessonDir, 'art.json')).then(sha256, () => ''), await dirHash(join(lessonDir, 'art'))],
      lexicon: provider.byPhrase && (await exists(lexicon)) ? sha256(await readFile(lexicon)) : '',
    }),
  )
}

/**
 * Отметка «готово»: ключ входа, файл и его размер со временем правки. Пишется только после успешного рендера, поэтому
 * оборванный рендер оставляет урок без отметки, и перезапуск соберёт его заново. Размер и время ловят случай, когда
 * ролик урока с тех пор перезаписал `npm run video` с другими настройками.
 */
interface Stamp {
  key: string
  file: string
  size: number
  mtimeMs: number
  seconds: number
}

async function readStamp(stampFile: string, key: string): Promise<Stamp | null> {
  const stamp: Stamp | null = await readFile(stampFile, 'utf8').then(JSON.parse, () => null)
  if (stamp === null || stamp.key !== key) return null
  const info = await stat(stamp.file).catch(() => null)
  return info !== null && info.size === stamp.size && info.mtimeMs === stamp.mtimeMs ? stamp : null
}

async function writeStamp(stampFile: string, key: string, file: string, seconds: number): Promise<void> {
  const info = await stat(file)
  const stamp: Stamp = { key, file, size: info.size, mtimeMs: info.mtimeMs, seconds }
  // Через временный файл: оборванная запись не оставит полуотметку.
  await writeFile(stampFile + '.tmp', JSON.stringify(stamp, null, 2) + '\n')
  await rename(stampFile + '.tmp', stampFile)
}

// Слово над названием на заставке вместо «Сцена N»: заставка открывает урок, а не сцену.
const CARD_LABEL: Record<string, string> = { ru: 'Урок' }
const CARD_AUDIO = 'card.wav'

/**
 * Заставка-глава — та же композиция Film из одной сцены без кадра и кода: название курса сверху, «Урок N» и название
 * главы крупно. Рисует её Remotion, а не ffmpeg: склейка без перекодирования требует одинаковых кодеков и настроек
 * у всех кусков, а их проще всего получить тем же рендером, что и у уроков. Звук — тишина: у куска без звуковой
 * дорожки склейка `-c copy` сломала бы звук всего фильма.
 */
export function cardProps(
  courseTitle: string,
  number: number,
  title: string,
  language: string,
  profile: PlatformProfile,
  seconds: number,
  outline: { number: number; title: string }[],
): FilmProps {
  const labels = LABELS[language]
  if (!labels) throw new Error(`нет подписей кадра для языка «${language}»: добавьте их в src/film/labels.ts`)
  // Тело заставки — оглавление курса: пройденные с галочкой, текущий подсвечен. Зритель видит, где он в курсе,
  // а пустая середина кадра не выглядит как сломанный рендер. Подписи справа — только по-русски, как и CARD_LABEL.
  const rows = outline.map((ch) => ({
    text: `${pad(ch.number)}. ${ch.title}`,
    value: ch.number === number ? 'сейчас' : '',
    // ✓ у пройденных; accent значка не рисует — у текущего видна только подпись «сейчас», у будущих ничего
    // (у muted значок «?», он читался бы как «неясно»).
    tone: ch.number < number ? ('ok' as const) : ('accent' as const),
  }))
  return {
    lessonId: `course/card-${pad(number)}`,
    title: courseTitle,
    language,
    labels: { ...labels, scene: CARD_LABEL[language] ?? labels.scene },
    overlay: null,
    profile,
    scenes: [{ number, title, illustration: '', art: [{ kind: 'checklist', rows }], code: [], audio: CARD_AUDIO, durationInFrames: Math.round(seconds * profile.fps), captions: [] }],
  }
}

export async function makeCourse(request: CourseRequest, deps: CourseDeps = {}): Promise<CourseResult> {
  const make = deps.make ?? makeVideo
  const run = deps.run ?? spawnRun
  const measure = deps.seconds ?? (async (file: string) => (await probeMedia(file)).seconds)
  const { make: base, outDir } = request
  const profile = base.videoProfile
  const cardSeconds = request.cardSeconds ?? 3
  await mkdir(outDir, { recursive: true })

  // Сначала разбор всех уроков: урок, чей блок не разбирается, виден в отчёте сразу и пропускается, а не роняет
  // курс через полчаса рендера. Чинить блок — дело урока, не сборки.
  const plan = await Promise.all(
    request.lessonFiles.map(async (file, i) => {
      const markdown = await readFile(file, 'utf8')
      try {
        const manifest = parseVideoBlock(markdown, { path: file, language: base.language })
        return { number: i + 1, file, manifest, title: chapterTitle(markdown, manifest.header.titles[0]!), error: null }
      } catch (error) {
        return { number: i + 1, file, manifest: null, title: null, error: (error as Error).message }
      }
    }),
  )

  const cardStamp = (number: number) => join(outDir, 'cards', pad(number), `${profile.id}.done.json`)
  const lessonStamp = (id: string) => join(base.workRoot, id, `course-${profile.id}.done.json`)
  // --rebuild снимает все отметки курса до первого рендера, а не просто не читает их: упади пересборка на 2-м,
  // перезапуск без флага обязан собрать 2-й и дальше заново, а не взять их ролики от старого кода.
  if (request.rebuild) {
    for (const item of plan) {
      await rm(cardStamp(item.number), { force: true })
      if (item.manifest !== null) await rm(lessonStamp(item.manifest.id), { force: true })
    }
  }

  const lessons: CourseLesson[] = []
  const parts: { file: string; seconds: number; chapter: string | null }[] = [] // chapter — с этого куска начинается глава
  for (const item of plan) {
    if (item.manifest === null) {
      lessons.push({ number: item.number, file: item.file, title: null, status: 'skipped', seconds: null, error: item.error, videoFile: null })
      continue
    }
    const chapter = `${pad(item.number)}. ${item.title}`

    if (request.cards) {
      const outline = plan.flatMap((p) => (p.title === null ? [] : [{ number: p.number, title: p.title }]))
      const props = cardProps(request.title, item.number, item.title, base.language, profile, cardSeconds, outline)
      const cardDir = join(outDir, 'cards', pad(item.number))
      const cardFile = join(outDir, 'cards', `${pad(item.number)}-${profile.id}.mp4`)
      const stampFile = cardStamp(item.number)
      const key = sha256(JSON.stringify(props))
      let stamp = await readStamp(stampFile, key)
      if (stamp === null) {
        await mkdir(cardDir, { recursive: true })
        await writeFile(join(cardDir, CARD_AUDIO), silenceWav(Math.round(cardSeconds * 24000)))
        await renderFilm({ props, audioDir: cardDir, propsFile: join(cardDir, `${profile.id}.json`), outFile: cardFile }, run)
        await writeStamp(stampFile, key, cardFile, await measure(cardFile))
        stamp = (await readStamp(stampFile, key))!
      }
      parts.push({ file: cardFile, seconds: stamp.seconds, chapter })
    }

    const lessonDir = join(base.workRoot, item.manifest.id)
    const stampFile = lessonStamp(item.manifest.id)
    const key = await lessonKey(item.manifest.source.sha256, lessonDir, base)
    let stamp = await readStamp(stampFile, key)
    const status = stamp === null ? 'built' : 'reused'
    if (stamp === null) {
      let videoFile: string
      try {
        videoFile = (await make({ ...base, lessonFile: item.file, reel: null }, deps.run)).videoFile
      } catch (error) {
        // Курс останавливается: склеивать фильм с дырой молча нельзя. Готовые уроки сохранили отметки — перезапуск
        // начнёт с этого.
        throw new Error(`урок ${item.number} (${item.file}): ${(error as Error).message}. Собранные уроки при перезапуске не пересоберутся`)
      }
      await writeStamp(stampFile, key, videoFile, await measure(videoFile))
      stamp = (await readStamp(stampFile, key))!
    }
    lessons.push({ number: item.number, file: item.file, title: item.title, status, seconds: stamp.seconds, error: null, videoFile: stamp.file })
    parts.push({ file: stamp.file, seconds: stamp.seconds, chapter: request.cards ? null : chapter })
  }
  if (parts.length === 0) throw new Error('ни один урок не собрался: склеивать нечего')

  // Главы — по длинам кусков: глава начинается с заставки (если она есть) и кончается там, где начнётся следующая.
  const chapters: Chapter[] = []
  let t = 0
  for (const part of parts) {
    if (part.chapter !== null) chapters.push({ title: part.chapter, start: t, end: t })
    t += part.seconds
    chapters.at(-1)!.end = t
  }

  const listFile = join(outDir, `${profile.id}.concat.txt`)
  const metaFile = join(outDir, `${profile.id}.chapters.txt`)
  const filmFile = join(outDir, `${profile.id}.mp4`)
  const partFile = join(outDir, `${profile.id}.part.mp4`)
  // Путь в списке concat — в одинарных кавычках; кавычка внутри пути закрывается, экранируется и открывается снова.
  await writeFile(listFile, parts.map((p) => `file '${resolve(p.file).replaceAll("'", `'\\''`)}'\n`).join(''))
  await writeFile(metaFile, ffmetadata(request.title, chapters))
  // -c copy: уроки уже сжаты одинаково одним рендером — склейка за секунды и без потери качества.
  // -map_chapters 1: главы берутся из файла метаданных, а не из первого урока.
  // +faststart: индекс (moov) переносится в начало файла — без него браузер не перематывает, пока не скачает всё.
  // Пишем во временный файл и переименовываем: оборванная склейка не выдаёт себя за готовый фильм.
  await run(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-i', metaFile, '-map', '0', '-map_metadata', '1', '-map_chapters', '1', '-c', 'copy', '-movflags', '+faststart', partFile],
    outDir,
  )
  await rename(partFile, filmFile)

  // Длина фильма — сумма измеренных кусков: на ней же стоят главы. Склейка без перекодирования длину не меняет.
  const seconds = t
  return { lessons, chapters, filmFile, seconds, overLimit: request.maxSeconds !== null && seconds > request.maxSeconds }
}
