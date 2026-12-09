import type { VoiceLines } from '../contract.ts'

// Обратные кавычки — разметка кода, а не текст: голос их не читает, содержимое остаётся.
const forVoice = (narration: string) => narration.replaceAll('`', '')

export const voiceLines: VoiceLines = (manifest) => [
  ...manifest.scenes.map((scene) => ({ id: scene.lineId, text: forVoice(scene.narration), language: manifest.language })),
  // Сцена рилса целиком звучит той же репликой, что в ролике; своя реплика нужна только обрезанной сцене.
  ...manifest.reels.flatMap((reel) =>
    reel.parts
      .filter((part) => part.until !== null)
      .map((part) => ({ id: part.lineId, text: forVoice(part.narration), language: manifest.language })),
  ),
]
