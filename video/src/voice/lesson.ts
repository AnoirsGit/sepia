// Озвучка урока: реплики → фразы → кэш или провайдер → склейка фраз в WAV реплики → voice.json.
// Контракт видит только итог (WAV на реплику и voice.json); нарезка на фразы и кэш — внутреннее дело этого шага.
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { VoiceClip, VoiceLesson, VoiceLine, VoiceProvider, VoiceTrack } from '../contract.ts'
import { voiceLines } from './lines.ts'
import { applyLexicon, loadLexicon, splitPhrases, type LexiconTerm } from './phrases.ts'
import { concatWavs, wavSeconds } from './wav.ts'

export interface VoiceOptions {
  /** Пауза между фразами одной реплики, секунды. 0,3 — догадка, подбирается на слух. */
  pauseSeconds?: number
  /** Папка готовых фраз. По умолчанию `<папка озвучки>/../cache` — рядом с папками провайдеров, не внутри них. */
  cacheDir?: string
  /** Словарь произношений. По умолчанию — `video/lexicon/<язык урока>.json`. */
  lexicon?: LexiconTerm[]
}

const DEFAULT_PAUSE_SECONDS = 0.3

/**
 * Озвучка с настройками. `voiceLesson` ниже — она же с умолчаниями; отдельная фабрика нужна тестам и сборке,
 * чтобы подставить свой кэш, паузу или словарь, не меняя сигнатуру из контракта.
 */
export function makeVoiceLesson(options: VoiceOptions): VoiceLesson {
  return async (manifest, provider, outDir) => {
    await mkdir(outDir, { recursive: true })
    // Кэш — не внутри outDir: эта папка уходит в рендер как public-папка, и тысячи фраз копировались бы в него.
    const cacheDir = options.cacheDir ?? join(dirname(outDir), 'cache')
    await mkdir(cacheDir, { recursive: true })
    const lexicon = options.lexicon ?? (await loadLexicon(manifest.language))

    // Тишине нарезка и словарь не нужны: она не читает текст, ей нужна только длина «слова / 2,2» на всю реплику.
    // Нарезанная по фразам, она разошлась бы с этим правилом на отсчёт-другой: каждая фраза округляется отдельно.
    const speaks = provider.name !== 'silence'
    const lines = voiceLines(manifest)
    const phrasesOf = new Map<string, VoiceLine[]>() // id реплики → её фразы с ключом кэша вместо id
    for (const line of lines) {
      const texts = speaks ? splitPhrases(line.text).map((p) => applyLexicon(p, lexicon)) : [line.text]
      phrasesOf.set(line.id, texts.map((text) => ({ id: cacheKey(text, line.language, provider), text, language: line.language })))
    }

    await synthesizeMissing([...phrasesOf.values()].flat(), provider, cacheDir)

    const pause = speaks ? (options.pauseSeconds ?? DEFAULT_PAUSE_SECONDS) : 0
    const clips: VoiceClip[] = []
    for (const line of lines) {
      const file = `${line.id}.wav`
      const parts = phrasesOf.get(line.id)!.map((phrase) => join(cacheDir, `${phrase.id}.wav`))
      await concatWavs(parts, pause, join(outDir, file))
      // Длина — из готового файла: так в неё честно входят и фразы, и паузы между ними.
      clips.push({ id: line.id, file, seconds: await wavSeconds(join(outDir, file)) })
    }

    const track: VoiceTrack = { version: 1, lessonId: manifest.id, sourceSha256: manifest.source.sha256, provider: provider.name, clips }
    await writeFile(join(outDir, 'voice.json'), JSON.stringify(track, null, 2) + '\n')
    return track
  }
}

export const voiceLesson: VoiceLesson = makeVoiceLesson({})

/**
 * Ключ фразы — sha256 от всего, от чего зависит её звук: текст после словаря, язык, провайдер и его настройки
 * (модель, образец голоса). Одинаковое зерно одинакового звука не гарантирует — на другой видеокарте оно звучит
 * иначе, — поэтому воспроизводимость даёт только сохранённый файл: совпал ключ — берём его, модель не зовём.
 */
function cacheKey(text: string, language: string, provider: VoiceProvider): string {
  const key = { text, language, provider: provider.name, settings: provider.settings }
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

/** Озвучить фразы, которых ещё нет в кэше, одной пачкой и положить их в кэш под ключами. */
async function synthesizeMissing(phrases: VoiceLine[], provider: VoiceProvider, cacheDir: string): Promise<void> {
  const missing = new Map<string, VoiceLine>() // по ключу: одна фраза в сцене и в рилсе озвучивается один раз
  for (const phrase of phrases) {
    if (!missing.has(phrase.id) && !(await exists(join(cacheDir, `${phrase.id}.wav`)))) missing.set(phrase.id, phrase)
  }
  if (missing.size === 0) return

  // Провайдер пишет во временную папку, а в кэш файлы переносятся только после успеха: оборванный запуск
  // не оставит в кэше недописанный звук, который потом выдавался бы за готовый.
  const tmp = await mkdtemp(join(cacheDir, 'new-'))
  try {
    const asked = [...missing.values()]
    const clips = await provider.synthesize(asked, tmp)
    const got = clips.map((c) => c.id).join(', ')
    if (got !== asked.map((p) => p.id).join(', ')) {
      throw new Error(`провайдер ${provider.name} вернул клипы не на те id или не в том порядке: ${got}`)
    }
    for (const clip of clips) await rename(join(tmp, clip.file), join(cacheDir, `${clip.id}.wav`))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
