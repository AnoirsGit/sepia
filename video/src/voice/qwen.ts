// Провайдер Qwen3-TTS: тонкая прослойка к скрипту video/tools/qwen_tts.py. Сам скрипт написан по официальному
// README модели (раздел «Voice Clone», сверено 09.12.2026). НА ЭТОЙ МАШИНЕ НЕ ЗАПУСКАЛСЯ: модель не установлена,
// а скачивать её по правилам проекта нельзя. Тесты проверяют только задание, которое здесь готовится.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { access, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { QwenProvider, VoiceClip } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { wavSeconds } from './wav.ts'

// resolve — чтобы у папки не было косой черты в конце.
const VIDEO_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SCRIPT = join(VIDEO_DIR, 'tools', 'qwen_tts.py')

// Модель принимает язык полным английским именем (README, параметр `language`), а манифест хранит код.
const LANGUAGES: Record<string, string> = {
  ru: 'Russian',
  en: 'English',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
  pt: 'Portuguese',
  es: 'Spanish',
  it: 'Italian',
}

export const qwenProvider: QwenProvider = (options, run = spawnRun) => {
  // Образец голоса читается сразу: его нет — ошибка до разбора и озвучки, а не через минуту загрузки модели.
  const refAudioSha256 = createHash('sha256').update(readFileSync(options.refAudio)).digest('hex')
  return {
    name: 'qwen3-tts',
    /**
     * От чего зависит звук: это уходит в ключ кэша фраз (lesson.ts). Образец — по содержимому, а не по пути:
     * новый образец под старым именем иначе получил бы из кэша старый голос. Путь к Python и видеокарта сюда
     * не входят — от них звук не меняется по смыслу, и пересоздавать кэш из-за переезда окружения незачем.
     */
    settings: { model: options.model, refAudioSha256, refText: options.refText },
    byPhrase: true, // модель надёжна только на коротких кусках: реплика идёт ей фразами
    async synthesize(lines, outDir) {
      // Язык проверяется до запуска: ошибка через минуту загрузки модели стоила бы дороже.
      const jobLines = lines.map((line) => {
        const language = LANGUAGES[line.language]
        if (language === undefined) throw new Error(`реплика ${line.id}: язык «${line.language}» Qwen3-TTS не знает`)
        return { text: line.text, language, out: join(outDir, `${line.id}.wav`) }
      })
      const jobFile = join(outDir, 'qwen-job.json')
      const { model, device, refAudio, refText } = options
      await writeFile(jobFile, JSON.stringify({ model, device, refAudio, refText, lines: jobLines }, null, 2) + '\n')
      // Один запуск на все реплики: модель грузится в память десятки секунд, на каждую реплику так нельзя.
      await run(options.python, [SCRIPT, '--job', jobFile], VIDEO_DIR)

      const clips: VoiceClip[] = []
      for (const [i, line] of lines.entries()) {
        const out = jobLines[i]!.out
        try {
          await access(out)
        } catch {
          throw new Error(`реплика ${line.id}: скрипт Qwen не записал ${out}`)
        }
        clips.push({ id: line.id, file: `${line.id}.wav`, seconds: await wavSeconds(out) })
      }
      return clips
    },
  }
}
