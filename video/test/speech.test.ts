// Проверка распознаванием и выравнивание слов: меры и сборка ответа — здесь, Python подменяется записью.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RunCommand, SpeechTools, VoiceLine, VoiceTrack } from '../src/contract.ts'
import { splitCaptions } from '../src/film/captions.ts'
import { makeAlignVoice, spokenWords, wordTimings } from '../src/voice/align.ts'
import { cer, checkVoice, judge, lostWords } from '../src/voice/asr.ts'
import { silenceWav } from '../src/voice/wav.ts'

const tools: SpeechTools = { python: '/opt/speech/bin/python', device: 'cpu' }

test('CER: правки по буквам на длину текста, как jiwer.cer', () => {
  assert.equal(cer('кот', 'кот'), 0)
  assert.equal(cer('кот', 'кит'), 1 / 3)
  assert.equal(cer('кот', ''), 1)
  assert.equal(cer('', ''), 0)
  assert.equal(cer('абв где', 'абвгде'), 1 / 7, 'пробел — тоже знак')
})

test('пропавшие слова: сравнение по буквам, слова делятся по-разному, числа — до цифры', () => {
  const w = (s: string) => s.split(' ')
  assert.deepEqual(lostWords(w('раз два три четыре'), w('раз два три четыре')), [false, false, false, false])
  assert.deepEqual(lostWords(w('раз два три четыре пять'), w('раз пять')), [false, true, true, true, false])
  assert.deepEqual(lostWords(w('на конец кот'), w('наконец кот')), [false, false, false], '«на конец» = «наконец»')
  assert.deepEqual(lostWords(w('от 71 до 76'), w('от 71 до 71')), [false, false, false, true], 'не то число — пропало')
  assert.deepEqual(lostWords(w('раз два три'), w('раз лишнее два три')), [false, false, false], 'вставка не пропуск')
})

test('флаг: CER выше 0,05, три слова подряд или одно слово от трёх букв', () => {
  assert.equal(judge('a', 'раз два три', 'раз два три', []).flag, false)
  assert.equal(judge('a', 'раз два три', 'раз два тру', []).flag, true, 'CER 1/9')
  const C = 'бвгдзклмнпрстфх' // сто разных слов без цифр: цифры нормализация отделила бы от букв
  const words = Array.from({ length: 100 }, (_, i) => `ве${C[i % 15]}ра${C[Math.floor(i / 15)]}ик`)
  const long = words.join(' ')
  const cut = words.filter((_, i) => i < 10 || i > 12).join(' ')
  const j = judge('a', long, cut, [])
  assert.ok(j.cer < 0.05, 'букв потеряно мало')
  assert.equal(j.missingRun, 3)
  assert.equal(j.flag, true)
  const one = judge('a', long, words.filter((_, i) => i !== 50).join(' '), [])
  assert.deepEqual([one.missingRun, one.lost.length, one.flag], [1, 1, true], 'одно слово — уже флаг')
  const along = 'Мы с тобой пойдём в старый дом у реки и там спокойно посидим до самого вечера.'
  assert.equal(judge('a', along, along.replace(' в ', ' '), []).flag, false, 'предлог в одну букву Whisper глотает сам')
})

async function voiceDir(ids: string[]) {
  // Как в работе: data/video/<урок>/voice/<провайдер>; кэш меток ляжет рядом, в voice/align.
  const dir = join(await mkdtemp(join(tmpdir(), 'sepia speech озвучка-')), 'voice', 'espeech')
  await mkdir(dir, { recursive: true })
  for (const id of ids) await writeFile(join(dir, `${id}.wav`), silenceWav(24000))
  const track: VoiceTrack = { version: 1, lessonId: 'x/y', sourceSha256: 'abc', provider: 'espeech', clips: ids.map((id) => ({ id, file: `${id}.wav`, seconds: 1 })) }
  await writeFile(join(dir, 'voice.json'), JSON.stringify(track))
  return { dir, track }
}

const lines: VoiceLine[] = [
  { id: 'scene-01', text: 'Ставим Python три.', language: 'ru' },
  { id: 'scene-02', text: 'Раз два.', language: 'ru' },
]

test('проверка: одно задание скрипту, asr.json рядом с voice.json, временных файлов в папке озвучки нет', async () => {
  const { dir, track } = await voiceDir(['scene-01', 'scene-02'])
  const calls: { command: string; args: string[]; job: any }[] = []
  const run: RunCommand = async (command, args) => {
    const job = JSON.parse(await readFile(args[3]!, 'utf8'))
    calls.push({ command, args, job })
    const out = { lines: [
      { id: 'scene-01', heard: 'Ставим Пайтон.' },
      { id: 'scene-02', heard: 'Раз, 2. Продолжение следует.' },
    ] }
    await writeFile(args[5]!, JSON.stringify(out))
  }
  const result = await checkVoice(lines, track, dir, tools, run)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.command, tools.python)
  assert.ok(calls[0]!.args[0]!.endsWith('tools/speech_check.py'))
  assert.equal(calls[0]!.args[1], 'asr')
  assert.deepEqual(calls[0]!.job, {
    language: 'ru',
    device: 'cpu',
    lines: [
      { id: 'scene-01', text: 'Ставим Python три.', wav: join(dir, 'scene-01.wav') },
      { id: 'scene-02', text: 'Раз два.', wav: join(dir, 'scene-02.wav') },
    ],
  })
  assert.deepEqual(result.map((r) => [r.id, r.flag]), [['scene-01', true], ['scene-02', false]])
  assert.equal(result[0]!.heard, 'Ставим Пайтон.')
  assert.deepEqual(result[0]!.lost, ['3'], 'Python — по словарю озвучки, пропало «три»')
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'asr.json'), 'utf8')), result)
  assert.deepEqual((await readdir(dir)).sort(), ['asr.json', 'scene-01.wav', 'scene-02.wav', 'voice.json'])
})

test('выравнивание: словарь — для голоса, метки — написанным словам; кэш не зовёт скрипт второй раз', async () => {
  const { dir, track } = await voiceDir(['scene-01', 'scene-02'])
  const lexicon = [{ written: 'Python', spoken: 'па́йтон' }]
  const calls: any[] = []
  const run: RunCommand = async (_command, args) => {
    const job = JSON.parse(await readFile(args[3]!, 'utf8'))
    calls.push(job)
    const out = { lines: job.lines.map((l: { id: string; words: string[] }) => ({ id: l.id, spans: l.words.map((_, i) => [i * 300, i * 300 + 250]) })) }
    await writeFile(args[5]!, JSON.stringify(out))
  }
  const align = makeAlignVoice(lexicon)
  const aligned = await align(lines, track, dir, tools, run)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].lines[0].words, ['Ставим', 'пайтон', 'три.'], 'выравниватель ищет сказанное, без знака ударения')
  assert.deepEqual(aligned.clips[0]!.words, [
    { text: 'Ставим', startMs: 0, endMs: 250 },
    { text: 'Python', startMs: 300, endMs: 550 },
    { text: 'три.', startMs: 600, endMs: 850 },
  ])
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'voice.json'), 'utf8')), aligned)
  // Второй раз — тот же текст и тот же WAV: метки из кэша.
  await align(lines, track, dir, tools, run)
  assert.equal(calls.length, 1)
  // Перезаписали реплику — выравнивается только она.
  await writeFile(join(dir, 'scene-02.wav'), silenceWav(48000))
  await align(lines, track, dir, tools, run)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].lines.map((l: { id: string }) => l.id), ['scene-02'])
})

test('выравнивание: словарь поменял число слов — выравниваются написанные; меток не столько — слов нет', () => {
  assert.deepEqual(spokenWords('pip install', [{ written: 'pip install', spoken: 'пип-инсталл' }]), ['pip', 'install'])
  assert.equal(wordTimings('раз два', [[0, 100]]), null)
})

test('субтитры по меткам слов: показ начинается со своего слова, без дыр до конца голоса', () => {
  const words = [
    { text: 'Раз', startMs: 100, endMs: 400 },
    { text: 'два.', startMs: 500, endMs: 900 },
    { text: 'Три', startMs: 2000, endMs: 2300 },
    { text: 'четыре.', startMs: 2400, endMs: 2900 },
  ]
  const cues = splitCaptions('Раз два. Три четыре.', 90, 12, { words, fps: 30 })
  assert.deepEqual(cues, [
    { text: 'Раз два.', from: 0, to: 60, words: [3, 15] },
    { text: 'Три четыре.', from: 60, to: 90, words: [60, 72] },
  ])
  // Без меток — по доле слов, как раньше, и без подсветки слова.
  assert.deepEqual(splitCaptions('Раз два. Три четыре.', 90, 12).map((c) => c.from), [0, 45])
  assert.equal(splitCaptions('Раз два. Три четыре.', 90, 12)[0]!.words, undefined)
  // Меток не столько, сколько слов, — тоже по доле слов.
  assert.deepEqual(splitCaptions('Раз два. Три четыре.', 90, 12, { words: words.slice(0, 3), fps: 30 }).map((c) => c.from), [0, 45])
})
