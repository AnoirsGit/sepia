// Субтитры сцены. Меток слов у нас нет, поэтому время показа — приближение: доля кадров равна доле слов.
// Файл попадает в сборку для браузера (его зовёт calculateMetadata через plan.ts): импортов `node:` здесь нет.
import type { CaptionCue } from '../contract.ts'

export function splitCaptions(narration: string, speechFrames: number, maxWords: number): CaptionCue[] {
  // Обратные кавычки — разметка кода в блоке, а не текст: в кадре их не показываем.
  const sentences = narration.replaceAll('`', '').split(/(?<=[.!?…])\s+/)
  // Куски слов: предложение не склеивается со следующим, длинное режется подряд по maxWords.
  const chunks: string[][] = []
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean)
    for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords))
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  // Края считаются от числа слов до куска, а не от длины прошлого показа: так округление не копится,
  // а последний показ кончается ровно на speechFrames.
  const cues: CaptionCue[] = []
  let before = 0
  for (const chunk of chunks) {
    const from = Math.round((speechFrames * before) / total)
    before += chunk.length
    const to = Math.round((speechFrames * before) / total)
    cues.push({ text: chunk.join(' '), from, to })
  }
  return cues
}
