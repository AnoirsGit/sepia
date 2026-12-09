// Озвучка записью: владелец начитывает сцены сам. Звук для тестов делает ffmpeg на лету — в репозитории его нет.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FilmProps, LessonManifest, PlatformProfile, RunCommand } from '../src/contract.ts'
import { makeVideo } from '../src/make.ts'
import { voiceLesson } from '../src/voice/lesson.ts'
import { recordingProvider } from '../src/voice/recording.ts'
import { wavSeconds } from '../src/voice/wav.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson
const lessonFile = fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url))
const cliFile = fileURLToPath(new URL('../src/cli/make.ts', import.meta.url))

/** Тон 440 Гц нужной длины в нужном формате — как запись с телефона (m4a), ноутбука (wav) или из приложения (mp3). */
function tone(file: string, seconds: number) {
  const codec = file.endsWith('.m4a') ? ['-c:a', 'aac'] : file.endsWith('.mp3') ? ['-c:a', 'libmp3lame'] : ['-c:a', 'pcm_s16le']
  const made = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${seconds}`, '-ac', '2', ...codec, file])
  assert.equal(made.status, 0, String(made.stderr))
}

// Длины записей заготовки: три сцены и обрезанная сцена 1 для рилса 1. Форматы разные нарочно.
const takes = [
  ['scene-01.m4a', 4],
  ['scene-02.mp3', 6],
  ['scene-03.wav', 5],
  ['scene-01-reel-1.wav', 3],
] as const

async function recordAll(dir: string, skip: string[] = []) {
  await mkdir(dir, { recursive: true })
  for (const [name, seconds] of takes) if (!skip.includes(name)) tone(join(dir, name), seconds)
}

// Сжатые форматы тянут за собой доли кадра кодека на краях — длина сходится с точностью до сотых.
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.05, `${actual} ≈ ${expected}`)

test('запись: файл на реплику в любом из форматов, длины — из файлов, на выходе WAV 24 кГц моно', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sepia запись-'))
  await recordAll(join(root, 'record'))
  const out = join(root, 'voice', 'recording')
  const track = await voiceLesson(manifest, recordingProvider(join(root, 'record')), out)

  assert.equal(track.provider, 'recording')
  assert.deepEqual(track.clips.map((c) => c.id), ['scene-01', 'scene-02', 'scene-03', 'scene-01-reel-1'])
  takes.forEach(([, seconds], i) => close(track.clips[i]!.seconds, seconds))
  for (const clip of track.clips) {
    assert.equal(clip.file, `${clip.id}.wav`)
    const wav = await readFile(join(out, clip.file))
    assert.equal(wav.readUInt32LE(24), 24000, 'частота')
    assert.equal(wav.readUInt16LE(22), 1, 'моно')
    assert.equal(await wavSeconds(join(out, clip.file)), clip.seconds)
  }
})

test('запись: не хватает файлов — одна ошибка со всеми сценами, ничего не сконвертировано', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  await recordAll(join(root, 'record'), ['scene-02.mp3', 'scene-01-reel-1.wav'])
  const out = join(root, 'out')
  await assert.rejects(voiceLesson(manifest, recordingProvider(join(root, 'record')), out), (error: Error) => {
    assert.match(error.message, /сцена 2 \(scene-02\.wav, \.m4a или \.mp3\)/)
    assert.match(error.message, /сцена 1 до слов рилса 1 \(scene-01-reel-1\.wav, \.m4a или \.mp3\)/)
    assert.doesNotMatch(error.message, /сцена 3/)
    return true
  })
  await assert.rejects(access(join(out, 'scene-01.wav')), 'пока записи неполные, не конвертируется ничего')
})

test('запись: файл не читается — ошибка с его именем; два файла на одну сцену — ошибка', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  const dir = join(root, 'record')
  await recordAll(dir, ['scene-02.mp3'])
  await writeFile(join(dir, 'scene-02.mp3'), 'это текст, а не звук')
  await assert.rejects(voiceLesson(manifest, recordingProvider(dir), join(root, 'a')), /scene-02\.mp3.*не читается/)

  tone(join(dir, 'scene-03.m4a'), 1)
  await assert.rejects(recordingProvider(dir).synthesize([{ id: 'scene-03', text: 'x', language: 'ru' }], join(root, 'b')), /scene-03\.m4a.*scene-03\.wav|scene-03\.wav.*scene-03\.m4a/)
})

test('запись: сквозная сборка на заготовке — ролик и рилс из длин записей', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  await recordAll(join(workRoot, 'fixtures', 'demo-lesson', 'record'))
  const calls: string[][] = []
  const run: RunCommand = async (_command, args) => {
    calls.push(args)
  }
  const provider = recordingProvider(join(workRoot, 'fixtures', 'demo-lesson', 'record'))
  const result = await makeVideo({ lessonFile, language: 'ru', provider, videoProfile: youtube, reelProfile: reels, reel: 1, workRoot }, run)

  assert.equal(calls.length, 2)
  const video: FilmProps = JSON.parse(await readFile(join(result.dir, 'film', 'youtube-16x9.json'), 'utf8'))
  // Сцена 2 записана на 6 с: при 30 к/с и паузе 0,4 с — 192 кадра, а не 885, как у тишины.
  assert.equal(video.scenes[1]!.durationInFrames, 192)
  assert.ok(calls[0]!.includes('--public-dir=' + join(result.dir, 'voice', 'recording')))
})

const runCli = (...args: string[]) => spawnSync(process.execPath, [cliFile, ...args], { encoding: 'utf8' })

test('команда --script: что и в какой файл читать, ничего не пишет', async () => {
  const out = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  const result = runCli(lessonFile, '--script', '--out', out)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /fixtures\/demo-lesson\/record/)
  for (const name of ['scene-01', 'scene-02', 'scene-03', 'scene-01-reel-1']) assert.match(result.stdout, new RegExp(`${name}\\.wav`))
  // Текст — как его читать: без обратных кавычек.
  assert.match(result.stdout, /Сложи в Python одну десятую и две десятых\./)
  assert.ok(!result.stdout.includes('`'))
  await assert.rejects(access(join(out, 'fixtures')), '--script файлов не пишет')
})

test('команда --voice recording: записей нет — код 1, список сцен, рендер не напечатан', async () => {
  const out = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  const result = runCli(lessonFile, '--voice', 'recording', '--print', '--out', out)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /нет записей/)
  assert.match(result.stderr, /сцена 1 \(scene-01/)
  assert.ok(!result.stdout.includes('remotion render'))
})

test('команда --voice recording: записи на месте — рендер ролика и рилса', async () => {
  const out = await mkdtemp(join(tmpdir(), 'sepia-rec-'))
  await recordAll(join(out, 'fixtures', 'demo-lesson', 'record'))
  const result = runCli(lessonFile, '--voice', 'recording', '--print', '--out', out)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.split('\n').filter((line) => line.includes('remotion render')).length, 2)
})
