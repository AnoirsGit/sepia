// Вся цепочка без браузера: разбор, озвучка тишиной и план настоящие, а рендер подменён записью «что было бы
// запущено». Команда проверяется отдельным процессом — так, как её зовёт человек.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FilmProps, LessonManifest, PlatformProfile, RunCommand, VoiceTrack } from '../src/contract.ts'
import { filmFrames } from '../src/film/plan.ts'
import { makeVideo } from '../src/make.ts'
import { silenceProvider } from '../src/voice/silence.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const expectedManifest: LessonManifest = manifestJson
const expectedVoice: VoiceTrack = voiceJson
const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson
const lessonFile = fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url))
const cliFile = fileURLToPath(new URL('../src/cli/make.ts', import.meta.url))

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'))

function fakeRender() {
  const calls: { command: string; args: string[]; cwd: string }[] = []
  const run: RunCommand = async (command, args, cwd) => {
    calls.push({ command, args, cwd })
  }
  return { run, calls }
}

const request = (workRoot: string, reel = 1) => ({
  lessonFile,
  language: 'ru',
  provider: silenceProvider(),
  videoProfile: youtube,
  reelProfile: reels,
  reel,
  workRoot,
})

test('makeVideo: манифест, озвучка, свойства ролика и рилса, два рендера по порядку', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-make-'))
  const { run, calls } = fakeRender()
  const result = await makeVideo(request(workRoot), run)

  const dir = join(workRoot, 'fixtures', 'demo-lesson')
  assert.equal(result.dir, dir)
  // source.path — абсолютный путь к уроку: по нему урок находят потом; остальное — ровно заготовка.
  const manifest: LessonManifest = await readJson(result.manifestFile)
  assert.equal(manifest.source.path, lessonFile)
  assert.deepEqual({ ...manifest, source: { ...manifest.source, path: '' } }, { ...expectedManifest, source: { ...expectedManifest.source, path: '' } })
  assert.equal(result.voiceFile, join(dir, 'voice', 'silence', 'voice.json'))
  assert.deepEqual(await readJson(result.voiceFile), expectedVoice)

  const videoProps: FilmProps = await readJson(join(dir, 'film', 'youtube-16x9.json'))
  const reelProps: FilmProps = await readJson(join(dir, 'film', 'reels-9x16-reel-1.json'))
  assert.equal(filmFrames(videoProps), 2506)
  assert.equal(filmFrames(reelProps), 1355)

  assert.equal(result.videoFile, join(dir, 'out', 'youtube-16x9.mp4'))
  assert.equal(result.reelFile, join(dir, 'out', 'reels-9x16-reel-1.mp4'))
  assert.equal(calls.length, 2)
  assert.ok(calls[0]!.args.includes(result.videoFile) && calls[0]!.args.includes('--props=' + join(dir, 'film', 'youtube-16x9.json')))
  assert.ok(calls[1]!.args.includes(result.reelFile) && calls[1]!.args.includes('--props=' + join(dir, 'film', 'reels-9x16-reel-1.json')))
  for (const call of calls) assert.ok(call.args.includes('--public-dir=' + join(dir, 'voice', 'silence')))
  // Рендер подменён, поэтому .mp4 нет; остальные пути результата обязаны существовать.
  for (const file of [result.manifestFile, result.voiceFile]) await access(file)
})

test('makeVideo: рилса 9 нет — ошибка до первого рендера', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-make-'))
  const { run, calls } = fakeRender()
  await assert.rejects(makeVideo(request(workRoot, 9), run), /рилс 9/)
  assert.equal(calls.length, 0)
})

const runCli = (...args: string[]) => spawnSync(process.execPath, [cliFile, ...args], { encoding: 'utf8' })

test('команда --print: файлы готовы, рендер только напечатан', async () => {
  // Пробел и кириллица в пути: аргументы уходят программам массивом, без оболочки.
  const out = await mkdtemp(join(tmpdir(), 'sepia make ролик-'))
  const result = runCli(lessonFile, '--print', '--out', out)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.split('\n').filter((line) => line.includes('remotion render')).length, 2)
  await access(join(out, 'fixtures', 'demo-lesson', 'film', 'reels-9x16-reel-1.json'))
  await access(join(out, 'fixtures', 'demo-lesson', 'voice', 'silence', 'scene-01.wav'))
})

test('команда: без урока — код 1 и подсказка; неизвестный профиль — код 1 и список профилей', () => {
  const noLesson = runCli()
  assert.equal(noLesson.status, 1)
  assert.match(noLesson.stderr, /npm run video -- <урок\.md>/)

  const badProfile = runCli(lessonFile, '--print', '--reel-profile', 'nope')
  assert.equal(badProfile.status, 1)
  assert.match(badProfile.stderr, /nope.*reels-9x16.*youtube-16x9/)
  assert.ok(!badProfile.stderr.includes('    at '), 'без стека')
})

test('makeVideo: reel null — только ролик, один рендер (так зовёт сборка курса)', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-make-'))
  const { run, calls } = fakeRender()
  const result = await makeVideo({ ...request(workRoot), reel: null }, run)
  assert.equal(result.reelFile, null)
  assert.equal(calls.length, 1)
  assert.ok(calls[0]!.args.includes(result.videoFile))
})
