// Провайдер ESpeech-TTS-1 RL-V2 — русский F5-TTS с клоном голоса по образцу. Перенесён из lantern, где он выбран голосом
// уроков после замера (lantern/docs/research/voice-male.md, 08.12.2026): CER 0 на клоне, тембр держит, ударения ставит
// RUAccent. Тонкая прослойка к video/tools/espeech_tts.py; веса и окружение Python — снаружи, путь к Python в настройках.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { access, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EspeechOptions, EspeechProvider, VoiceClip } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { wavSeconds } from './wav.ts'

const VIDEO_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SCRIPT = join(VIDEO_DIR, 'tools', 'espeech_tts.py')

/**
 * Фильтры реплики после склейки. `clarity` — набор из замера lantern: срез гула ниже 80 Гц, +2,5 дБ около 3 кГц
 * (разборчивость согласных), мягкий де-эссер и компрессор. Громкость — всегда −16 LUFS: так звучат ролики площадок,
 * и сцены одного урока не прыгают по громкости.
 */
export const POST_FILTERS: Record<EspeechOptions['post'], string> = {
  none: '',
  clarity:
    'highpass=f=80,equalizer=f=3200:t=q:w=0.8:g=2.5,deesser=i=0.3:m=0.5:f=0.5,' +
    'acompressor=threshold=-20dB:ratio=2.5:attack=5:release=80:makeup=2',
}
export const LOUDNORM = 'loudnorm=I=-16:TP=-1.5:LRA=11'

export const espeechProvider: EspeechProvider = (options, run = spawnRun) => {
  const post = POST_FILTERS[options.post]
  if (post === undefined) throw new Error(`espeech: фильтра «${options.post}» нет; есть: ${Object.keys(POST_FILTERS).join(', ')}`)
  // Образец читается сразу: нет файла — ошибка до разбора и до минуты загрузки модели.
  const refAudioSha256 = createHash('sha256').update(readFileSync(options.refAudio)).digest('hex')
  const { nfe, cfg, speed, seed, refText } = options
  return {
    name: 'espeech',
    // От чего зависит звук фразы. Фильтр реплики сюда не входит: он не трогает фразы в кэше, а реплика собирается заново.
    settings: {
      model: 'ESpeech/ESpeech-TTS-1_RL-V2',
      refAudioSha256,
      refText,
      nfe: String(nfe),
      cfg: String(cfg),
      speed: String(speed),
      seed: String(seed),
    },
    // По предложениям: на целой сцене F5 проглатывал и путал слова (в lantern — 5 сцен из 46), по предложениям — ни разу.
    byPhrase: true,
    pauseSeconds: 0.15, // пауза склейки предложений из lantern: 0,3 на этом темпе звучит рвано
    lineFilter: [post, LOUDNORM].filter(Boolean).join(','),
    async synthesize(lines, outDir) {
      if (lines.some((line) => line.language !== 'ru')) throw new Error('espeech: модель только русская, а в уроке другой язык')
      const jobLines = lines.map((line) => ({ text: line.text, out: join(outDir, `${line.id}.wav`) }))
      const jobFile = join(outDir, 'espeech-job.json')
      await writeFile(jobFile, JSON.stringify({ refAudio: options.refAudio, refText, nfe, cfg, speed, seed, lines: jobLines }, null, 2) + '\n')
      // Один запуск на все фразы: модель, вокодер и RUAccent грузятся один раз.
      await run(options.python, [SCRIPT, '--job', jobFile], VIDEO_DIR)

      const clips: VoiceClip[] = []
      for (const [i, line] of lines.entries()) {
        const out = jobLines[i]!.out
        try {
          await access(out)
        } catch {
          throw new Error(`реплика ${line.id}: скрипт ESpeech не записал ${out}`)
        }
        clips.push({ id: line.id, file: `${line.id}.wav`, seconds: await wavSeconds(out) })
      }
      return clips
    },
  }
}
