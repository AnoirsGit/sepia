import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SilenceProvider, VoiceClip } from '../contract.ts'
import { silenceWav, wavSeconds } from './wav.ts'

// Темп диктора: 2,2 слова в секунду — тем же числом автор блока оценивает длину сцены.
const WORDS_PER_SECOND = 2.2

/** Тишина длиной «слова / 2,2»: ролик собирается целиком без модели и без видеокарты. */
export const silenceProvider: SilenceProvider = () => ({
  name: 'silence',
  settings: {}, // тишина зависит только от числа слов
  byPhrase: false, // длина «слова / 2,2» считается на всю реплику, фразы ей не нужны
  async synthesize(lines, outDir) {
    const clips: VoiceClip[] = []
    for (const line of lines) {
      const words = line.text.split(/\s+/).filter(Boolean).length
      const file = join(outDir, `${line.id}.wav`)
      await writeFile(file, silenceWav(Math.round((words / WORDS_PER_SECOND) * 24000)))
      // Длина читается из файла, а не из формулы — тем же путём, что у настоящего голоса.
      clips.push({ id: line.id, file: `${line.id}.wav`, seconds: await wavSeconds(file) })
    }
    return clips
  },
})
