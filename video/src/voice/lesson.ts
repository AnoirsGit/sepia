// Озвучка урока: реплики → WAV на реплику → voice.json. Модель получает реплику фразами через кэш, тишина и запись —
// целиком. Контракт видит только итог (WAV на реплику и voice.json); фразы и кэш — внутреннее дело этого шага.
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PauseSettings, VoiceClip, VoiceLesson, VoiceLine, VoiceProvider, VoiceTrack } from '../contract.ts'
import { voiceLines } from './lines.ts'
import { applyLexicon, loadLexicon, splitPhrases, type LexiconTerm } from './phrases.ts'
import { spawnRun } from '../run.ts'
import { joinWithPauses } from './pauses.ts'
import { concatWavs, encodeWav, readWav, wavSeconds } from './wav.ts'

export interface VoiceOptions {
  /** Пауза между фразами одной реплики, секунды. Нет — своя у провайдера, нет и её — 0,3 (догадка, подбирается на слух). */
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
    const lines = voiceLines(manifest)
    const clips = provider.byPhrase ? await byPhrase(lines, provider, outDir, options, manifest.language) : await whole(lines, provider, outDir)

    const track: VoiceTrack = { version: 1, lessonId: manifest.id, sourceSha256: manifest.source.sha256, provider: provider.name, clips }
    await writeFile(join(outDir, 'voice.json'), JSON.stringify(track, null, 2) + '\n')
    return track
  }
}

export const voiceLesson: VoiceLesson = makeVoiceLesson({})

/**
 * Реплики целиком, прямо в папку озвучки: тишине текст не нужен, запись читает человек. Ни фраз, ни словаря, ни
 * кэша: ключ по тексту отдал бы старый файл после того, как владелец перезаписал сцену тем же текстом.
 */
async function whole(lines: VoiceLine[], provider: VoiceProvider, outDir: string): Promise<VoiceClip[]> {
  const clips = await provider.synthesize(lines, outDir)
  checkIds(provider, clips, lines)
  return clips
}

/** Модель читает текст сама: реплика → фразы → словарь → кэш или провайдер → склейка фраз в WAV реплики. */
async function byPhrase(lines: VoiceLine[], provider: VoiceProvider, outDir: string, options: VoiceOptions, language: string): Promise<VoiceClip[]> {
  // Кэш — не внутри outDir: эта папка уходит в рендер как public-папка, и тысячи фраз копировались бы в него.
  const cacheDir = options.cacheDir ?? join(dirname(outDir), 'cache')
  await mkdir(cacheDir, { recursive: true })
  const lexicon = options.lexicon ?? (await loadLexicon(language))

  const phrasesOf = new Map<string, VoiceLine[]>() // id реплики → её фразы с ключом кэша вместо id
  for (const line of lines) {
    const texts = splitPhrases(line.text).map((p) => applyLexicon(p, lexicon))
    phrasesOf.set(line.id, texts.map((text) => ({ id: cacheKey(text, line.language, provider), text, language: line.language })))
  }
  await synthesizeMissing([...phrasesOf.values()].flat(), provider, cacheDir)

  const pause = options.pauseSeconds ?? provider.pauseSeconds ?? DEFAULT_PAUSE_SECONDS
  const clips: VoiceClip[] = []
  for (const line of lines) {
    const file = `${line.id}.wav`
    const phrases = phrasesOf.get(line.id)!
    const parts = phrases.map((phrase) => join(cacheDir, `${phrase.id}.wav`))
    if (provider.pause) {
      // Паузы как в lantern: края фраз режутся до речи, паузы ставятся заново. Тексты — без хвоста провайдера.
      const joined = join(outDir, `.${line.id}.joined.wav`)
      await writeFile(joined, await joinPaused(parts, phrases.map((p) => p.text), provider.pause))
      try {
        await concatWavs([joined], 0, join(outDir, file), spawnRun, provider.lineFilter)
      } finally {
        await rm(joined, { force: true })
      }
    } else {
      await concatWavs(parts, pause, join(outDir, file), spawnRun, provider.lineFilter)
    }
    // Длина — из готового файла: так в неё честно входят и фразы, и паузы между ними.
    clips.push({ id: line.id, file, seconds: await wavSeconds(join(outDir, file)) })
  }
  return clips
}

/** Фразы из кэша → одна реплика с паузами. Частота у фраз одного провайдера одна; разная — ошибка, а не тихий сдвиг. */
async function joinPaused(files: string[], texts: string[], pause: PauseSettings): Promise<Buffer> {
  const read = await Promise.all(files.map((f) => readWav(f)))
  const rate = read[0]!.rate
  if (read.some((r) => r.rate !== rate)) throw new Error(`фразы с разной частотой: ${[...new Set(read.map((r) => r.rate))].join(', ')} Гц`)
  return encodeWav(joinWithPauses(read.map((r) => r.samples), texts, rate, pause), rate)
}

/** Провайдер обязан вернуть клип на каждую просьбу и в том же порядке: иначе звук ляжет не на ту сцену. */
function checkIds(provider: VoiceProvider, clips: VoiceClip[], asked: VoiceLine[]) {
  const got = clips.map((c) => c.id).join(', ')
  if (got !== asked.map((p) => p.id).join(', ')) {
    throw new Error(`провайдер ${provider.name} вернул клипы не на те id или не в том порядке: ${got}`)
  }
}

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
    checkIds(provider, clips, asked)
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
