// Qwen3-TTS на этой машине не запускался: здесь проверяется только задание, которое провайдер готовит скрипту,
// и что он делает с результатом. Python подменяется записью «что было бы запущено».
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import type { QwenOptions, RunCommand, VoiceLine } from '../src/contract.ts'
import { qwenProvider } from '../src/voice/qwen.ts'
import { silenceWav } from '../src/voice/wav.ts'

// Образец голоса провайдер читает сразу (его хэш — в ключе кэша), поэтому файл настоящий; путь с пробелом и кириллицей.
const sampleDir = mkdtempSync(join(tmpdir(), 'sepia qwen образец-'))
const refAudio = join(sampleDir, 'голос.wav')
writeFileSync(refAudio, silenceWav(2400))

const options: QwenOptions = {
  python: '/opt/qwen/bin/python',
  model: 'Qwen/Qwen3-TTS-12Hz-1.7B-Base',
  refAudio,
  refText: 'Что сказано в образце.',
  device: 'cuda:0',
}

const lines: VoiceLine[] = [
  { id: 'a', text: 'Первая фраза.', language: 'ru' },
  { id: 'b', text: 'Вторая фраза.', language: 'ru' },
]

interface Job {
  model: string
  device: string
  refAudio: string
  refText: string
  lines: { text: string; language: string; out: string }[]
}

/** Подставной Python: запоминает вызов и кладёт по WAV в полсекунды на каждую реплику задания. */
function fakePython(writeFiles = true) {
  const calls: { command: string; args: string[]; cwd: string; job: Job }[] = []
  const run: RunCommand = async (command, args, cwd) => {
    const job: Job = JSON.parse(await readFile(args[2]!, 'utf8'))
    calls.push({ command, args, cwd, job })
    if (writeFiles) for (const line of job.lines) await writeFile(line.out, silenceWav(12000))
  }
  return { run, calls }
}

test('qwen: одно задание на все реплики, настройки и язык из README, длины — из WAV', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-qwen-'))
  const { run, calls } = fakePython()
  const provider = qwenProvider(options, run)
  assert.equal(provider.name, 'qwen3-tts')
  const clips = await provider.synthesize(lines, dir)

  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call!.command, options.python)
  assert.ok(call!.args[0]!.endsWith('tools/qwen_tts.py') && isAbsolute(call!.args[0]!))
  assert.equal(call!.args[1], '--job')
  assert.equal(call!.args[2], join(dir, 'qwen-job.json'))
  assert.ok(call!.cwd.endsWith('video'))
  const { model, device, refAudio, refText } = options
  assert.deepEqual(call!.job, {
    model,
    device,
    refAudio,
    refText,
    lines: [
      { text: 'Первая фраза.', language: 'Russian', out: join(dir, 'a.wav') },
      { text: 'Вторая фраза.', language: 'Russian', out: join(dir, 'b.wav') },
    ],
  })
  assert.deepEqual(clips, [
    { id: 'a', file: 'a.wav', seconds: 0.5 },
    { id: 'b', file: 'b.wav', seconds: 0.5 },
  ])
})

test('qwen: скрипт не положил файл — ошибка с id реплики', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-qwen-'))
  await assert.rejects(qwenProvider(options, fakePython(false).run).synthesize(lines, dir), /реплика a:/)
})

test('qwen: неизвестный язык — ошибка до запуска', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-qwen-'))
  const { run, calls } = fakePython()
  await assert.rejects(qwenProvider(options, run).synthesize([{ id: 'x', text: 'x', language: 'xx' }], dir), /xx/)
  assert.equal(calls.length, 0)
})

test('qwen: отказ скрипта доходит наружу', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-qwen-'))
  const run: RunCommand = async () => {
    throw new Error('python вышел с кодом 1')
  }
  await assert.rejects(qwenProvider(options, run).synthesize(lines, dir), /кодом 1/)
})

test('qwen: в ключ кэша идут модель и хэш образца голоса, а не путь к Python и не видеокарта', () => {
  const before = qwenProvider(options).settings
  assert.deepEqual(Object.keys(before), ['model', 'refAudioSha256', 'refText'])
  assert.deepEqual(qwenProvider({ ...options, python: '/другой/python', device: 'cuda:1' }).settings, before)
  // Новый образец под тем же именем — другой ключ: кэш не отдаст старый голос.
  const other = join(sampleDir, 'другой.wav')
  writeFileSync(other, silenceWav(2400))
  writeFileSync(refAudio, silenceWav(4800))
  assert.notEqual(qwenProvider(options).settings.refAudioSha256, before.refAudioSha256)
  assert.equal(qwenProvider({ ...options, refAudio: other }).settings.refAudioSha256, before.refAudioSha256, 'тот же звук по другому пути — тот же ключ')
  writeFileSync(refAudio, silenceWav(2400))
})

test('qwen: образца голоса нет — ошибка сразу, до озвучки', () => {
  assert.throws(() => qwenProvider({ ...options, refAudio: join(sampleDir, 'нет.wav') }), /нет\.wav/)
})
