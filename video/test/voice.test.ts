import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { LessonManifest, VoiceClip, VoiceLine, VoiceProvider, VoiceTrack } from '../src/contract.ts'
import { makeVoiceLesson, voiceLesson } from '../src/voice/lesson.ts'
import { voiceLines } from '../src/voice/lines.ts'
import { silenceProvider } from '../src/voice/silence.ts'
import { encodeWav, silenceWav, wavSeconds } from '../src/voice/wav.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const expected: VoiceTrack = voiceJson

const tempDir = () => mkdtemp(join(tmpdir(), 'sepia-voice-'))

/** Куски WAV по порядку: имя и содержимое. Тест сам разбирает файл, чтобы не проверять wav.ts им же. */
function chunks(buf: Buffer): Map<string, Buffer> {
  const found = new Map<string, Buffer>()
  for (let at = 12; at + 8 <= buf.length; ) {
    const size = buf.readUInt32LE(at + 4)
    found.set(buf.toString('latin1', at, at + 4), buf.subarray(at + 8, at + 8 + size))
    at += 8 + size + (size % 2)
  }
  return found
}

test('реплики урока: сцены по порядку, потом обрезанные куски рилсов; без обратных кавычек', () => {
  const lines = voiceLines(manifest)
  assert.deepEqual(lines.map((l) => l.id), ['scene-01', 'scene-02', 'scene-03', 'scene-01-reel-1'])
  for (const line of lines) {
    assert.ok(!line.text.includes('`'), line.id)
    assert.equal(line.language, 'ru')
  }
  assert.ok(lines[3]!.text.endsWith('как компьютер хранит дроби.'))
  assert.ok(lines[1]!.text.includes('Модуль decimal показывает'))
})

test('озвучка тишиной даёт ровно заготовку, voice.json и четыре WAV на диске', async () => {
  const dir = join(await tempDir(), 'voice', 'silence')
  const track = await voiceLesson(manifest, silenceProvider(), dir)
  assert.deepEqual(track, expected)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'voice.json'), 'utf8')), expected)
  assert.ok((await readFile(join(dir, 'voice.json'), 'utf8')).endsWith('}\n'))
  const files = (await readdir(dir)).filter((f) => f.endsWith('.wav')).sort()
  assert.deepEqual(files, ['scene-01-reel-1.wav', 'scene-01.wav', 'scene-02.wav', 'scene-03.wav'])

  for (const clip of track.clips) {
    const buf = await readFile(join(dir, clip.file))
    assert.equal(buf.toString('latin1', 0, 4), 'RIFF')
    assert.equal(buf.toString('latin1', 8, 12), 'WAVE')
    const parts = chunks(buf)
    const fmt = parts.get('fmt ')!
    assert.equal(fmt.readUInt16LE(0), 1, 'PCM')
    assert.equal(fmt.readUInt16LE(2), 1, 'моно')
    assert.equal(fmt.readUInt32LE(4), 24000)
    assert.equal(fmt.readUInt16LE(14), 16)
    assert.ok(parts.get('data')!.every((b) => b === 0), `${clip.id}: звук — нули`)
    assert.equal(await wavSeconds(join(dir, clip.file)), clip.seconds)
  }
})

test('wavSeconds: лишний кусок между fmt и data не мешает; не WAV — ошибка с именем файла', async () => {
  const dir = await tempDir()
  const plain = silenceWav(48000)
  // Собираем тот же звук, но со вставленным куском LIST между `fmt ` и `data`, как пишут Python-библиотеки.
  const list = Buffer.concat([Buffer.from('LIST', 'latin1'), Buffer.from([5, 0, 0, 0]), Buffer.from('INFOx', 'latin1'), Buffer.from([0])])
  const body = Buffer.concat([plain.subarray(12, 36), list, plain.subarray(36)])
  const head = Buffer.from('RIFF\0\0\0\0WAVE', 'latin1')
  head.writeUInt32LE(4 + body.length, 4)
  await writeFile(join(dir, 'odd.wav'), Buffer.concat([head, body]))
  assert.equal(await wavSeconds(join(dir, 'odd.wav')), 2)

  await writeFile(join(dir, 'not.wav'), 'это текст, а не звук')
  await assert.rejects(wavSeconds(join(dir, 'not.wav')), /not\.wav/)
})

test('провайдер вернул клипы не на те id — озвучка отказывает', async () => {
  const wrong: VoiceProvider = {
    name: 'wrong',
    settings: {},
    byPhrase: false,
    async synthesize(lines, outDir) {
      const clips = await silenceProvider().synthesize(lines, outDir)
      return clips.reverse()
    },
  }
  await assert.rejects(voiceLesson(manifest, wrong, await tempDir()), /id/)
})

/**
 * Подставной голос: секунда звука на слово, записывает каждый вызов. Ненулевые байты — чтобы склейка с паузой
 * была видна по содержимому, а не только по длине.
 */
function countingProvider(settings: Record<string, string> = {}) {
  const calls: VoiceLine[][] = []
  const provider: VoiceProvider = {
    name: 'test-voice',
    settings,
    byPhrase: true,
    async synthesize(lines: VoiceLine[], outDir: string): Promise<VoiceClip[]> {
      calls.push(lines)
      const clips: VoiceClip[] = []
      for (const line of lines) {
        const wav = silenceWav(line.text.split(/\s+/).filter(Boolean).length * 24000)
        wav.fill(1, 44)
        await writeFile(join(outDir, `${line.id}.wav`), wav)
        clips.push({ id: line.id, file: `${line.id}.wav`, seconds: await wavSeconds(join(outDir, `${line.id}.wav`)) })
      }
      return clips
    },
  }
  return { provider, calls }
}

const lexicon = [{ written: 'Python', spoken: 'па́йтон' }]

test('настоящий голос: фраза за фразой, словарь применён, сцена — сумма фраз и пауз', async () => {
  const root = await tempDir()
  const { provider, calls } = countingProvider()
  const voice = makeVoiceLesson({ pauseSeconds: 0.5, cacheDir: join(root, 'cache'), lexicon })
  const track = await voice(manifest, provider, join(root, 'out'))

  assert.equal(calls.length, 1, 'провайдер зовётся одной пачкой: модель грузится один раз')
  const texts = calls[0]!.map((l) => l.text)
  assert.ok(texts.includes('Сложи в па́йтон одну десятую и две десятых.'))
  assert.ok(texts.every((t) => !t.includes('Python')))
  // Рилс 1 — начало сцены 1 теми же фразами: второй раз их не озвучиваем.
  assert.equal(new Set(texts).size, texts.length)
  assert.equal(texts.length, 6 + 6 + 9)

  // Сцена 1: шесть фраз, 52 слова — 52 секунды звука и пять пауз между фразами.
  const scene1 = track.clips[0]!
  assert.equal(scene1.seconds, 52 + 5 * 0.5)
  assert.equal(await wavSeconds(join(root, 'out', scene1.file)), scene1.seconds)
  // Рилс 1 — четыре фразы, 34 слова.
  assert.equal(track.clips[3]!.seconds, 34 + 3 * 0.5)
  assert.equal(track.provider, 'test-voice')
})

test('кэш фраз: второй запуск с тем же текстом и настройками провайдера не зовёт', async () => {
  const root = await tempDir()
  const cacheDir = join(root, 'cache')
  const first = countingProvider({ model: 'm1' })
  const a = await makeVoiceLesson({ cacheDir, lexicon })(manifest, first.provider, join(root, 'a'))
  assert.equal(first.calls.length, 1)

  const second = countingProvider({ model: 'm1' })
  const b = await makeVoiceLesson({ cacheDir, lexicon })(manifest, second.provider, join(root, 'b'))
  assert.equal(second.calls.length, 0, 'всё взято из кэша')
  assert.deepEqual(b, a)
  assert.deepEqual(await readFile(join(root, 'b', 'scene-02.wav')), await readFile(join(root, 'a', 'scene-02.wav')))

  // Другая модель — другой ключ: озвучивается заново.
  const third = countingProvider({ model: 'm2' })
  await makeVoiceLesson({ cacheDir, lexicon })(manifest, third.provider, join(root, 'c'))
  assert.equal(third.calls.length, 1)
  // Другой словарь меняет текст фразы — заново только фразы с Python (их две в сцене 1, одна в рилсе — та же).
  const fourth = countingProvider({ model: 'm1' })
  await makeVoiceLesson({ cacheDir, lexicon: [{ written: 'Python', spoken: 'пайтон' }] })(manifest, fourth.provider, join(root, 'd'))
  assert.deepEqual(fourth.calls.map((c) => c.length), [2])
  // Во временных папках провайдера ничего не осталось: в кэше только готовые фразы.
  assert.ok((await readdir(cacheDir)).every((f) => /^[0-9a-f]{64}\.wav$/.test(f)))
})

test('пауза и фильтр провайдера: пауза между фразами — своя, фильтр ffmpeg ложится на готовую реплику', async () => {
  const lines: VoiceLine[] = [{ id: 'x', text: 'Раз два. Три.', language: 'ru' }]
  const one: LessonManifest = { ...manifest, scenes: [{ ...manifest.scenes[0]!, lineId: 'x', narration: lines[0]!.text }], reels: [] }
  const { provider } = countingProvider()
  // apad добавляет ровно секунду тишины в конец: так видно, что фильтр сработал, и сработал один раз на реплику.
  const filtered: VoiceProvider = { ...provider, pauseSeconds: 0.5, lineFilter: 'apad=pad_dur=1' }
  const dir = join(await tempDir(), 'voice', 'test-voice')
  const track = await makeVoiceLesson({ lexicon: [] })(one, filtered, dir)
  // Фразы по секунде на слово: 2 + 1, пауза 0,5 своя, а не 0,3 по умолчанию, и секунда фильтра.
  assert.equal(track.clips[0]!.seconds, 4.5)
})

test('паузы провайдера: края фраз срезаны, после предложения — sentence, в конце — scene; фильтр — после', async () => {
  const lines: VoiceLine[] = [{ id: 'x', text: 'Раз два. Три.', language: 'ru' }]
  const one: LessonManifest = { ...manifest, scenes: [{ ...manifest.scenes[0]!, lineId: 'x', narration: lines[0]!.text }], reels: [] }
  const rate = 24000
  // Фраза как у F5: 0,3 с тишины, по 0,5 с тона на слово, 0,2 с тишины в конце.
  const provider: VoiceProvider = {
    name: 'paused-voice',
    settings: {},
    byPhrase: true,
    pauseSeconds: 5, // при паузах не используется
    pause: { sentence: 0.65, comma: 0.2, scene: 0.3, pad: ' . . .' },
    lineFilter: 'apad=pad_dur=1',
    async synthesize(asked, outDir) {
      const clips: VoiceClip[] = []
      for (const line of asked) {
        const words = line.text.split(/\s+/).length
        const x = new Float32Array(Math.round((0.5 + 0.5 * words) * rate))
        for (let i = 0.3 * rate; i < (0.3 + 0.5 * words) * rate; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 200 * i) / rate)
        await writeFile(join(outDir, `${line.id}.wav`), encodeWav(x, rate))
        clips.push({ id: line.id, file: `${line.id}.wav`, seconds: x.length / rate })
      }
      return clips
    },
  }
  const dir = join(await tempDir(), 'voice', 'paused-voice')
  const track = await makeVoiceLesson({ lexicon: [] })(one, provider, dir)
  // 0,05 в начале + (1 + 0,12 запаса) + 0,65 + (0,5 + 0,12) + 0,3 в конце + секунда фильтра.
  const want = 0.05 + 1.12 + 0.65 + 0.62 + 0.3 + 1
  assert.ok(Math.abs(track.clips[0]!.seconds - want) < 0.05, `${track.clips[0]!.seconds} ≠ ${want}`)
  // Во временных файлах склейки в папке озвучки ничего не осталось.
  assert.deepEqual((await readdir(dir)).sort(), ['voice.json', 'x.wav'])
})
