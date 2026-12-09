// Субтитры сцены. Есть метки слов (выравнивание, `--align`) — показ начинается, когда звучит его первое слово.
// Нет — время показа приближённое: доля кадров равна доле слов.
// Файл попадает в сборку для браузера (его зовёт calculateMetadata через plan.ts): импортов `node:` здесь нет.
import type { CaptionCue, WordTiming } from '../contract.ts'

export function splitCaptions(
  narration: string,
  speechFrames: number,
  maxWords: number,
  timed?: { words: WordTiming[]; fps: number },
): CaptionCue[] {
  // Обратные кавычки — разметка кода в блоке, а не текст: в кадре их не показываем.
  const sentences = narration.replaceAll('`', '').split(/(?<=[.!?…])\s+/)
  // Куски слов: предложение не склеивается со следующим, длинное режется подряд по maxWords.
  const chunks: string[][] = []
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean)
    for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords))
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  // Метки годятся, только если их ровно по слову на слово субтитров: иначе показ встал бы не на своё слово.
  if (timed && timed.words.length === total && total > 0) return byWords(chunks, timed.words, timed.fps, speechFrames)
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

/**
 * Показ — от кадра, где звучит его первое слово, до начала следующего показа; последний — до конца голоса. Так
 * субтитры по-прежнему покрывают голос без дыр (на паузе между фразами висит прошлый показ), а меняются вместе со словом.
 */
function byWords(chunks: string[][], words: WordTiming[], fps: number, speechFrames: number): CaptionCue[] {
  const starts: number[] = []
  let at = 0
  for (const chunk of chunks) {
    // Первый показ — с нулевого кадра: тишина в начале WAV без подписи выглядела бы как сбой.
    const frame = at === 0 ? 0 : Math.round((words[at]!.startMs / 1000) * fps)
    // Не раньше прошлого показа и не позже конца голоса: метки бывают неточны на краях.
    starts.push(Math.min(Math.max(frame, starts.at(-1) ?? 0), speechFrames))
    at += chunk.length
  }
  // Кадр каждого слова — для подсветки звучащего слова; не раньше начала показа и не позже его конца.
  let index = 0
  return chunks.map((chunk, i) => {
    const from = starts[i]!
    const to = starts[i + 1] ?? speechFrames
    const frames = chunk.map(() => Math.min(Math.max(Math.round((words[index++]!.startMs / 1000) * fps), from), to))
    return { text: chunk.join(' '), from, to, words: frames }
  })
}
