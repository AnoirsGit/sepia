// ESpeech здесь не запускается: проверяется задание, которое провайдер готовит скрипту, ключ кэша и фильтры реплики.
// Живая проверка на карте — docs/video-pipeline.md, «Как проверять».
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import type { EspeechOptions, RunCommand, VoiceLine } from '../src/contract.ts'
import { ESPEECH_PRESETS, espeechOptions, espeechProvider, LOUDNORM, POST_FILTERS } from '../src/voice/espeech.ts'
import { PAUSE_DEFAULTS } from '../src/voice/pauses.ts'
import { silenceWav } from '../src/voice/wav.ts'

const sampleDir = mkdtempSync(join(tmpdir(), 'sepia espeech образец-'))
const refAudio = join(sampleDir, 'голос.wav')
writeFileSync(refAudio, silenceWav(2400))

const options: EspeechOptions = {
  python: '/opt/espeech/bin/python',
  refAudio,
  refText: 'Что сказано в образце.',
  nfe: 64,
  cfg: 2.5,
  speed: 0.92,
  seed: 42,
  post: 'clarity',
  pause: false, // прежняя склейка: так в задании видно текст фразы без хвоста
}
const lines: VoiceLine[] = [
  { id: 'a', text: 'Первая фраза.', language: 'ru' },
  { id: 'b', text: 'Пишем па́йтон.', language: 'ru' },
]

function fakePython(writeFiles = true) {
  const calls: { command: string; args: string[]; cwd: string; job: any }[] = []
  const run: RunCommand = async (command, args, cwd) => {
    const job = JSON.parse(await readFile(args[2]!, 'utf8'))
    calls.push({ command, args, cwd, job })
    if (writeFiles) for (const line of job.lines) await writeFile(line.out, silenceWav(12000))
  }
  return { run, calls }
}

test('espeech: одно задание на все фразы, настройки голоса как есть, текст со словарём не трогается', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-espeech-'))
  const { run, calls } = fakePython()
  const provider = espeechProvider(options, run)
  assert.equal(provider.name, 'espeech')
  assert.equal(provider.byPhrase, true, 'по предложениям: на целой сцене F5 глотает слова')
  const clips = await provider.synthesize(lines, dir)
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call!.command, options.python)
  assert.ok(isAbsolute(call!.args[0]!) && call!.args[0]!.endsWith('tools/espeech_tts.py'))
  assert.deepEqual(call!.args.slice(1), ['--job', join(dir, 'espeech-job.json')])
  assert.deepEqual(call!.job, {
    refAudio,
    refText: options.refText,
    nfe: 64,
    cfg: 2.5,
    speed: 0.92,
    seed: 42,
    lines: [
      { text: 'Первая фраза.', out: join(dir, 'a.wav') },
      // Ударение словаря (U+0301) уходит как есть: в «+» его переводит скрипт, вместе с RUAccent.
      { text: 'Пишем па́йтон.', out: join(dir, 'b.wav') },
    ],
  })
  assert.deepEqual(clips, [
    { id: 'a', file: 'a.wav', seconds: 0.5 },
    { id: 'b', file: 'b.wav', seconds: 0.5 },
  ])
})

test('espeech без пауз: пауза 0,15 с, фильтр clarity и −16 LUFS на реплику; без clarity — только громкость', () => {
  const provider = espeechProvider(options)
  assert.equal(provider.pauseSeconds, 0.15)
  assert.equal(provider.pause, undefined)
  assert.equal(provider.lineFilter, `${POST_FILTERS.clarity},${LOUDNORM}`)
  assert.match(provider.lineFilter!, /loudnorm=I=-16/)
  assert.equal(espeechProvider({ ...options, post: 'none' }).lineFilter, LOUDNORM)
  assert.throws(() => espeechProvider({ ...options, post: 'громко' as never }), /громко/)
})

test('espeech: ключ кэша — образец по содержимому и всё, что меняет фразу; не Python и не фильтр реплики', () => {
  const before = espeechProvider(options).settings
  assert.deepEqual(Object.keys(before), ['model', 'refAudioSha256', 'refText', 'nfe', 'cfg', 'speed', 'seed'])
  assert.deepEqual(espeechProvider({ ...options, python: '/другой/python', post: 'none' }).settings, before)
  assert.notEqual(espeechProvider({ ...options, seed: 7 }).settings.seed, before.seed)
  assert.notEqual(espeechProvider({ ...options, speed: 1 }).settings.speed, before.speed)
})

test('espeech: не русский текст и нет образца — ошибки до запуска модели', async () => {
  const { run, calls } = fakePython()
  const dir = await mkdtemp(join(tmpdir(), 'sepia-espeech-'))
  await assert.rejects(espeechProvider(options, run).synthesize([{ id: 'x', text: 'Hi.', language: 'en' }], dir), /русск/)
  assert.equal(calls.length, 0)
  assert.throws(() => espeechProvider({ ...options, refAudio: join(sampleDir, 'нет.wav') }), /нет\.wav/)
})

test('espeech: скрипт не положил файл — ошибка с id реплики', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-espeech-'))
  await assert.rejects(espeechProvider(options, fakePython(false).run).synthesize(lines, dir), /реплика a:/)
})

test('espeech с паузами: к фразе дописан хвост « . . .», кроме коротких; паузы — у провайдера, склейке', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-espeech-'))
  const { run, calls } = fakePython()
  const provider = espeechProvider({ ...options, pause: PAUSE_DEFAULTS }, run)
  assert.deepEqual(provider.pause, PAUSE_DEFAULTS)
  await provider.synthesize([...lines, { id: 'c', text: 'Нет.', language: 'ru' }], dir)
  // «Нет.» — 7 байт: F5 считает таким фразам длительность по особому правилу, с хвостом оно бы не сработало.
  assert.deepEqual(calls[0]!.job.lines.map((l: { text: string }) => l.text), ['Первая фраза. . . .', 'Пишем па́йтон. . . .', 'Нет.'])
})

test('espeech: ключ кэша меняется с хвостом и рецептом; без пауз — прежний, числа пауз фразу не меняют', () => {
  const off = espeechProvider(options).settings
  const on = espeechProvider({ ...options, pause: PAUSE_DEFAULTS }).settings
  assert.equal(off.pad, undefined, 'без пауз ключи прежние: старый кэш годится')
  assert.equal(on.pad, ' . . .')
  assert.notDeepEqual(espeechProvider({ ...options, pause: { ...PAUSE_DEFAULTS, pad: ' …' } }).settings, on)
  // Паузы ставятся при склейке из кэша, фразы те же: заново на карте ничего не озвучивается.
  assert.deepEqual(espeechProvider({ ...options, pause: { ...PAUSE_DEFAULTS, sentence: 1 } }).settings, on)
  assert.notEqual(espeechProvider({ ...options, cfg: 2 }).settings.cfg, off.cfg)
})

test('настройки espeech: по умолчанию рецепт 01 и паузы lantern; рецепт 02 — одно поле; свои поля сильнее рецепта', () => {
  assert.deepEqual(ESPEECH_PRESETS, { '01': { cfg: 2.5, post: 'clarity' }, '02': { cfg: 2, post: 'none' } })
  const base = { refAudio, refText: 'Т.' }
  assert.deepEqual(espeechOptions(base, '/py'), {
    python: '/py', refAudio, refText: 'Т.', nfe: 64, cfg: 2.5, speed: 0.92, seed: 42, post: 'clarity', pause: PAUSE_DEFAULTS,
  })
  const two = espeechOptions({ ...base, preset: '02' }, '/py')
  assert.equal(two.cfg, 2)
  assert.equal(two.post, 'none')
  assert.deepEqual(two.pause, PAUSE_DEFAULTS, 'паузы от рецепта не зависят')
  assert.equal(espeechOptions({ ...base, preset: '02', cfg: 2.2 }, '/py').cfg, 2.2)
  // Паузы — по полям поверх умолчаний; false — склейка как раньше.
  assert.deepEqual(espeechOptions({ ...base, pause: { sentence: 0.8 } }, '/py').pause, { ...PAUSE_DEFAULTS, sentence: 0.8 })
  assert.equal(espeechOptions({ ...base, pause: false }, '/py').pause, false)
  assert.equal(espeechOptions({ ...base, python: '/свой' }, '/py').python, '/свой')
  assert.throws(() => espeechOptions({ ...base, preset: '03' }, '/py'), /03.*01, 02/)
  assert.throws(() => espeechOptions({ ...base, pause: { sentence: -1 } }, '/py'), /sentence/)
  assert.throws(() => espeechOptions(base, undefined), /SEPIA_ESPEECH_PYTHON/)
})
