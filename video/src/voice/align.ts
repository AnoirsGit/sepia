// Выравнивание слов: по известному тексту реплики и её WAV — когда звучит каждое слово. Распознавать не нужно, текст
// у нас есть, поэтому это forced alignment (MMS, ctc-forced-aligner), а не Whisper. Перенесено из lantern
// (tts/align.py): там на трёх уроках нашлись все 104 якоря из 104. Метки уходят в voice.json, и субтитры встают
// на голос, а не на долю слов. Модель MMS — CC-BY-NC-4.0: для канала с доходом заменить (docs/video-pipeline.md).
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AlignVoice, VoiceClip, VoiceLine, WordTiming } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { linesWithWav } from './asr.ts'
import { applyLexicon, loadLexicon, type LexiconTerm } from './phrases.ts'
import { SPEECH_SCRIPT, VIDEO_DIR } from './speech.ts'

const words = (text: string) => text.split(/\s+/).filter(Boolean)

/**
 * Что сказано вслух по словам. Голос читал текст после словаря («Python» → «па́йтон»), и выравнивателю проще найти
 * сказанное, чем написанное. Но метка нужна каждому написанному слову: если словарь поменял число слов, берётся
 * написанное — латиницу выравниватель всё равно переводит в звуки (uroman).
 */
export function spokenWords(text: string, lexicon: LexiconTerm[]): string[] {
  const written = words(text)
  const spoken = words(applyLexicon(text, lexicon).replaceAll('\u0301', ''))
  return spoken.length === written.length ? spoken : written
}

/** Слова реплики с метками. Меток не столько, сколько слов, — `null`: субтитры тогда идут по доле слов. */
export function wordTimings(text: string, spans: [number, number][]): WordTiming[] | null {
  const written = words(text)
  if (spans.length !== written.length) return null
  return written.map((word, i) => ({ text: word, startMs: spans[i]![0], endMs: spans[i]![1] }))
}

export function makeAlignVoice(lexicon?: LexiconTerm[]): AlignVoice {
  return async (lines, track, audioDir, tools, run = spawnRun) => {
    const terms = lexicon ?? (await loadLexicon(lines[0]?.language ?? 'ru'))
    // Кэш меток рядом с кэшем фраз, а не в папке озвучки: та уходит в рендер. Ключ — текст и байты WAV: перезаписали
    // реплику или поменяли текст — выравнивается заново.
    const cacheDir = join(dirname(audioDir), 'align')
    await mkdir(cacheDir, { recursive: true })
    const items = await Promise.all(
      linesWithWav(lines, track, audioDir).map(async ({ line, wav }) => {
        const key = createHash('sha256').update(line.text).update('\0').update(await readFile(wav)).digest('hex')
        return { line, wav, file: join(cacheDir, `${key}.json`), spans: await readCached(join(cacheDir, `${key}.json`)) }
      }),
    )

    const missing = items.filter((item) => item.spans === null)
    if (missing.length > 0) {
      const tmp = await mkdtemp(join(cacheDir, 'new-'))
      try {
        const job = {
          language: lines[0]!.language,
          device: tools.device,
          lines: missing.map(({ line, wav }) => ({ id: line.id, words: spokenWords(line.text, terms), wav })),
        }
        await writeFile(join(tmp, 'job.json'), JSON.stringify(job, null, 2) + '\n')
        await run(tools.python, [SPEECH_SCRIPT, 'align', '--job', join(tmp, 'job.json'), '--out', join(tmp, 'out.json')], VIDEO_DIR)
        const got: { lines: { id: string; spans: [number, number][] }[] } = JSON.parse(await readFile(join(tmp, 'out.json'), 'utf8'))
        for (const item of missing) {
          const one = got.lines.find((l) => l.id === item.line.id)
          if (!one) throw new Error(`реплика ${item.line.id}: скрипт выравнивания её не вернул`)
          item.spans = one.spans
          await writeFile(item.file, JSON.stringify(one.spans) + '\n')
        }
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    }

    const byId = new Map<string, VoiceLine & { spans: [number, number][] }>(items.map((i) => [i.line.id, { ...i.line, spans: i.spans! }]))
    const clips: VoiceClip[] = track.clips.map((clip) => {
      const item = byId.get(clip.id)
      const { words: _old, ...rest } = clip
      if (!item) return rest
      const timed = wordTimings(item.text, item.spans)
      if (timed === null) {
        console.warn(`реплика ${clip.id}: слов ${words(item.text).length}, меток ${item.spans.length} — субтитры по доле слов`)
        return rest
      }
      return { ...rest, words: timed }
    })
    const aligned = { ...track, clips }
    await writeFile(join(audioDir, 'voice.json'), JSON.stringify(aligned, null, 2) + '\n')
    return aligned
  }
}

export const alignVoice: AlignVoice = makeAlignVoice()

async function readCached(file: string): Promise<[number, number][] | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}
