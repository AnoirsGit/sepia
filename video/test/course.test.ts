// Сборка курса без браузера и без ffmpeg: урок «собирается» подставной функцией, рендер заставки и склейка —
// подставным `run`, который только записывает вызов и кладёт пустой файл туда, куда программа писала бы.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { MakeVideo, PlatformProfile, RunCommand } from '../src/contract.ts'
import { chapterTitle, courseLessons, ffmetadata, makeCourse, type CourseRequest } from '../src/course.ts'
import { spawnSync } from 'node:child_process'
import { clock } from '../src/cli/course.ts'
import { makeVideo } from '../src/make.ts'
import { silenceProvider } from '../src/voice/silence.ts'
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson
const demo = await readFile(fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url)), 'utf8')

/** Папка курса из трёх уроков-копий демо-урока: у каждого свой заголовок, значит свой хэш и своя глава. */
async function course(names = ['01-first', '02-second', '03-third']) {
  const root = await mkdtemp(join(tmpdir(), 'sepia-course-'))
  const dir = join(root, 'lessons', 'demo-course')
  await mkdir(dir, { recursive: true })
  const files: string[] = []
  for (const name of names) {
    const file = join(dir, `${name}.md`)
    await writeFile(file, demo.replace(/^# .*/, `# Урок ${name}: подзаголовок`))
    files.push(file)
  }
  return { root, dir, files, workRoot: join(root, 'out') }
}

/** Подставной `run`: ffmpeg пишет последний аргумент, remotion render — шестой; кладём туда пустой файл. */
function fakeRun() {
  const calls: { command: string; args: string[] }[] = []
  const run: RunCommand = async (command, args) => {
    calls.push({ command, args })
    const out = command === 'ffmpeg' ? args.at(-1)! : args[5]!
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, '')
  }
  return { run, calls }
}

/** Подставной урок: пишет «ролик» и запоминает, какие уроки собирал. `fail` — на каком уроке упасть. */
function fakeMake(fail?: string) {
  const made: string[] = []
  const make: MakeVideo = async (request) => {
    if (fail !== undefined && request.lessonFile.includes(fail)) throw new Error('remotion вышел с кодом 1')
    assert.equal(request.reel, null, 'курсу рилс не нужен')
    made.push(request.lessonFile.split('/').at(-1)!)
    const dir = join(request.workRoot, 'demo-course', request.lessonFile.split('/').at(-1)!.replace(/\.md$/, ''))
    const videoFile = join(dir, 'out', `${request.videoProfile.id}.mp4`)
    await mkdir(dirname(videoFile), { recursive: true })
    await writeFile(videoFile, `ролик ${request.lessonFile}`)
    return { dir, manifestFile: '', voiceFile: '', videoFile, reelFile: null, asr: null }
  }
  return { make, made }
}

// Длина: заставка 3 с, урок — 600 с (10 минут); реальная длина мерится ffprobe, здесь — по имени файла.
const seconds = async (file: string) => (file.includes('/cards/') ? 3 : 600)

const request = (c: Awaited<ReturnType<typeof course>>, over: Partial<CourseRequest> = {}): CourseRequest => ({
  lessonFiles: c.files,
  title: 'Демо-курс',
  outDir: join(c.workRoot, 'demo-course', 'course'),
  make: { language: 'ru', provider: silenceProvider(), videoProfile: youtube, reelProfile: reels, workRoot: c.workRoot },
  cards: false,
  maxSeconds: 3600,
  ...over,
})

test('уроки курса из папки: только NN-*.md и по порядку номеров', async () => {
  const c = await course(['02-second', '01-first', '10-tenth'])
  await writeFile(join(c.dir, 'mission.md'), '# Миссия курса\n')
  await writeFile(join(c.dir, 'project.md'), '# Проект\n')
  const files = await courseLessons([c.dir])
  assert.deepEqual(files.map((f) => f.split('/').at(-1)), ['01-first.md', '02-second.md', '10-tenth.md'])
  // Список файлов берётся как есть: порядок задаёт человек.
  assert.deepEqual(await courseLessons([c.files[1]!, c.files[0]!]), [c.files[1], c.files[0]])
})

test('название главы — заголовок урока до двоеточия', () => {
  assert.equal(chapterTitle('# Повтор без дубля: ключ идемпотентности\n\nтекст', 'запасное'), 'Повтор без дубля')
  assert.equal(chapterTitle('без заголовка', 'Первое название из шапки'), 'Первое название из шапки')
})

test('главы FFMETADATA: миллисекунды подряд, служебные знаки экранированы', () => {
  const text = ffmetadata('Курс = «агенты»', [
    { title: '01. Первый', start: 0, end: 600 },
    { title: '02. Второй; #2', start: 600, end: 1203.5 },
  ])
  assert.equal(
    text,
    ';FFMETADATA1\ntitle=Курс \\= «агенты»\n\n' +
      '[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=600000\ntitle=01. Первый\n\n' +
      '[CHAPTER]\nTIMEBASE=1/1000\nSTART=600000\nEND=1203500\ntitle=02. Второй\\; \\#2\n',
  )
})

test('курс: уроки по порядку, склейка без перекодирования, главы и faststart', async () => {
  const c = await course()
  const { make, made } = fakeMake()
  const { run, calls } = fakeRun()
  const result = await makeCourse(request(c), { make, run, seconds })

  assert.deepEqual(made, ['01-first.md', '02-second.md', '03-third.md'])
  assert.deepEqual(result.lessons.map((l) => [l.number, l.status, l.seconds, l.title]), [
    [1, 'built', 600, 'Урок 01-first'],
    [2, 'built', 600, 'Урок 02-second'],
    [3, 'built', 600, 'Урок 03-third'],
  ])
  assert.deepEqual(result.chapters.map((ch) => [ch.title, ch.start, ch.end]), [
    ['01. Урок 01-first', 0, 600],
    ['02. Урок 02-second', 600, 1200],
    ['03. Урок 03-third', 1200, 1800],
  ])
  assert.equal(result.seconds, 1800)
  assert.equal(result.overLimit, false)

  const ffmpeg = calls.filter((call) => call.command === 'ffmpeg')
  assert.equal(ffmpeg.length, 1)
  const args = ffmpeg[0]!.args.join(' ')
  // -c copy: уроки не перекодируются; +faststart: индекс в начале файла, иначе браузер не перематывает до загрузки.
  for (const part of ['-f concat', '-c copy', '-map_metadata 1', '-map_chapters 1', '-movflags +faststart']) assert.ok(args.includes(part), part)
  // Пишется во временный файл и переименовывается: оборванная склейка не выдаёт себя за фильм.
  assert.equal(result.filmFile, join(c.workRoot, 'demo-course', 'course', 'youtube-16x9.mp4'))
  assert.notEqual(ffmpeg[0]!.args.at(-1), result.filmFile)
  await readFile(result.filmFile)

  const list = await readFile(join(c.workRoot, 'demo-course', 'course', 'youtube-16x9.concat.txt'), 'utf8')
  assert.equal(list.split('\n').filter(Boolean).length, 3)
  assert.match(list, /^file '.*01-first\/out\/youtube-16x9\.mp4'$/m)
})

test('курс: второй запуск ничего не пересобирает; правка урока пересобирает только его', async () => {
  const c = await course()
  const first = fakeMake()
  await makeCourse(request(c), { make: first.make, run: fakeRun().run, seconds })

  const again = fakeMake()
  const result = await makeCourse(request(c), { make: again.make, run: fakeRun().run, seconds })
  assert.deepEqual(again.made, [])
  assert.deepEqual(result.lessons.map((l) => l.status), ['reused', 'reused', 'reused'])

  await writeFile(c.files[1]!, (await readFile(c.files[1]!, 'utf8')).replace('Выдуманный', 'Придуманный'))
  const edited = fakeMake()
  await makeCourse(request(c), { make: edited.make, run: fakeRun().run, seconds })
  assert.deepEqual(edited.made, ['02-second.md'])

  // Настройки — тоже вход: другой профиль ролика собирает всё заново, --rebuild — тоже.
  const rebuilt = fakeMake()
  await makeCourse(request(c, { rebuild: true }), { make: rebuilt.make, run: fakeRun().run, seconds })
  assert.equal(rebuilt.made.length, 3)
})

test('курс: упал на втором — ошибка с номером урока; перезапуск продолжает со второго', async () => {
  const c = await course()
  const broken = fakeMake('02-second')
  const { run, calls } = fakeRun()
  await assert.rejects(makeCourse(request(c), { make: broken.make, run, seconds }), /урок 2 .*02-second\.md.*remotion вышел с кодом 1/)
  assert.deepEqual(broken.made, ['01-first.md'])
  assert.equal(calls.filter((call) => call.command === 'ffmpeg').length, 0, 'без склейки неполного фильма')

  const resumed = fakeMake()
  const result = await makeCourse(request(c), { make: resumed.make, run: fakeRun().run, seconds })
  assert.deepEqual(resumed.made, ['02-second.md', '03-third.md'])
  assert.deepEqual(result.lessons.map((l) => l.status), ['reused', 'built', 'built'])
})

test('курс: урок без разбираемого блока пропускается с причиной, остальные склеиваются', async () => {
  const c = await course()
  await writeFile(c.files[1]!, '# Урок без блока\n\nтекст\n')
  const { make, made } = fakeMake()
  const result = await makeCourse(request(c), { make, run: fakeRun().run, seconds })
  assert.deepEqual(made, ['01-first.md', '03-third.md'])
  const skipped = result.lessons[1]!
  assert.equal(skipped.status, 'skipped')
  assert.match(skipped.error!, /нет блока «Для видео»/)
  // Номер главы — номер урока в курсе: пропуск не сдвигает «03» в «02».
  assert.deepEqual(result.chapters.map((ch) => ch.title), ['01. Урок 01-first', '03. Урок 03-third'])
})

test('курс: заставка-глава перед каждым уроком; глава начинается с заставки', async () => {
  const c = await course(['01-first', '02-second'])
  const { make } = fakeMake()
  const { run, calls } = fakeRun()
  const result = await makeCourse(request(c, { cards: true }), { make, run, seconds })

  const renders = calls.filter((call) => call.command === 'npx')
  assert.equal(renders.length, 2)
  const props = JSON.parse(await readFile(renders[0]!.args.find((a) => a.startsWith('--props='))!.slice('--props='.length), 'utf8'))
  assert.equal(props.title, 'Демо-курс')
  assert.equal(props.scenes.length, 1)
  assert.equal(props.scenes[0].title, 'Урок 01-first')
  assert.equal(props.scenes[0].durationInFrames, 3 * youtube.fps)
  assert.ok(props.scenes[0].audio, 'у заставки есть звук-тишина: без звуковой дорожки склейка -c copy сломается')

  assert.deepEqual(result.chapters.map((ch) => [ch.start, ch.end]), [
    [0, 603],
    [603, 1206],
  ])
  const list = await readFile(join(c.workRoot, 'demo-course', 'course', 'youtube-16x9.concat.txt'), 'utf8')
  assert.deepEqual(list.split('\n').filter(Boolean).map((l) => l.includes('/cards/')), [true, false, true, false])

  // Заставки тоже не перерисовываются второй раз.
  const second = fakeRun()
  await makeCourse(request(c, { cards: true }), { make: fakeMake().make, run: second.run, seconds })
  assert.equal(second.calls.filter((call) => call.command === 'npx').length, 0)
})

test('курс длиннее предела — предупреждение, а не отказ', async () => {
  const c = await course()
  const result = await makeCourse(request(c, { maxSeconds: 1500 }), { make: fakeMake().make, run: fakeRun().run, seconds })
  assert.equal(result.overLimit, true)
  await readFile(result.filmFile)
})

test('курс с настоящим makeVideo: урок без рилса, один рендер на урок', async () => {
  const c = await course(['01-first'])
  const { run, calls } = fakeRun()
  const result = await makeCourse(request(c), { make: makeVideo, run, seconds })
  assert.equal(calls.filter((call) => call.command === 'npx').length, 1)
  assert.equal(result.lessons[0]!.status, 'built')
})

test('длина для человека: минуты до часа, часы после', () => {
  assert.equal(clock(605.4), '10:05')
  assert.equal(clock(3769), '1:02:49')
})

test('команда: без уроков и с записью голоса — код 1 и одна строка причины', async () => {
  const cli = fileURLToPath(new URL('../src/cli/course.ts', import.meta.url))
  const none = spawnSync(process.execPath, [cli], { encoding: 'utf8' })
  assert.equal(none.status, 1)
  assert.match(none.stderr, /npm run video:course -- <папка курса/)
  const c = await course(['01-first'])
  const rec = spawnSync(process.execPath, [cli, c.dir, '--voice', 'recording'], { encoding: 'utf8' })
  assert.equal(rec.status, 1)
  assert.match(rec.stderr, /записью голоса не собирается/)
  assert.ok(!rec.stderr.includes('    at '), 'без стека')
})

test('курс: --rebuild упал на втором — перезапуск без флага не берёт старый второй, а пересобирает его', async () => {
  const c = await course()
  await makeCourse(request(c), { make: fakeMake().make, run: fakeRun().run, seconds })
  // Пересборка после правки кода: первый урок собрался заново, на втором упало.
  const broken = fakeMake('02-second')
  await assert.rejects(makeCourse(request(c, { rebuild: true, cards: true }), { make: broken.make, run: fakeRun().run, seconds }))
  assert.deepEqual(broken.made, ['01-first.md'])
  // Старые отметки сняты в начале пересборки: второй и третий — из старого кода, их нельзя выдать за готовые.
  const resumed = fakeMake()
  const result = await makeCourse(request(c, { cards: true }), { make: resumed.make, run: fakeRun().run, seconds })
  assert.deepEqual(resumed.made, ['02-second.md', '03-third.md'])
  assert.deepEqual(result.lessons.map((l) => l.status), ['reused', 'built', 'built'])
})
