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
  // Куски слов: предложение не склеивается со следующим, длинное режется по смыслу (splitSentence).
  const chunks: string[][] = []
  for (const sentence of sentences) chunks.push(...splitSentence(sentence.split(/\s+/).filter(Boolean), maxWords))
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

/**
 * Служебные слова, которые держатся за следующее: предлоги, союзы, частица «не». Показ, который кончается на них,
 * обрывает фразу («…картинку из своего | кэша в памяти»), а строка, которая на них кончается, выглядит опечаткой.
 */
const WEAK = new Set(
  (
    'в во на с со к ко у о об обо от до из за по под над при про для без через после перед между около кроме ' +
    'и а но или либо да не ни что чтобы как если когда где пока чем раз то ' +
    // Указательные и «свой» держатся за своё слово: «тот | же опыт», «из своего | кэша» читаются обрывом.
    'тот та те этот эта эти этого этой этом свой своя своё свои своего своей своем своём свою своих ' +
    'a an the to of in on at for and or but with by from not'
  ).split(' '),
)

const isWeak = (word: string) => WEAK.has(word.toLowerCase().replace(/[«"(]/g, ''))
/** Наречия, которые обычно стоят перед своим глаголом: «сначала | спроси» читается хуже, чем «| сначала спроси». */
const LEANS = new Set('сначала потом сразу тоже также уже ещё только даже почти очень всегда никогда'.split(' '))
/** Слово кончается знаком, на котором фразу можно прервать: запятая, двоеточие, точка с запятой, тире. */
const isPause = (word: string) => /[,:;)»"]$/.test(word) || word === '—' || word === '–'

/**
 * Длинное предложение — на ровные куски не длиннее `maxWords`, разрезы — по смыслу. Число кусков — наименьшее
 * возможное (больше показов — больше мельканий), а где резать, выбирает перебор всех вариантов по цене: неровные
 * куски, кусок на конце со служебным словом, кусок из одного слова и тире в начале — дороже; разрез после запятой
 * или двоеточия — дешевле. Предложение до 12 слов даёт не больше 12 вариантов на разрез — перебор мгновенный.
 */
export function splitSentence(words: string[], maxWords: number): string[][] {
  if (words.length <= maxWords) return words.length ? [words] : []
  const n = Math.ceil(words.length / maxWords)
  const even = words.length / n
  const cost = (from: number, to: number) => {
    const size = to - from
    const last = words[to - 1]!
    let c = (size - even) ** 2
    if (to < words.length) {
      if (isWeak(last)) c += 40
      if (LEANS.has(last.toLowerCase())) c += 15
      if (isPause(last)) c -= 12
      if (words[to] === '—' || words[to] === '–') c += 25
      // Частица держится за слово перед ней: «тот | же» хуже, чем «тот же |».
      if (/^(же|ли|бы|ж)[,.:;!?]*$/i.test(words[to]!)) c += 40
    }
    if (size === 1) c += 30
    return c
  }
  // best[k][i] — лучшая цена разрезать первые i слов на k кусков; from — где начался последний кусок.
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array(words.length + 1).fill(Infinity))
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array(words.length + 1).fill(-1))
  best[0]![0] = 0
  for (let k = 1; k <= n; k++) {
    for (let i = 1; i <= words.length; i++) {
      for (let j = Math.max(0, i - maxWords); j < i; j++) {
        const c = best[k - 1]![j]! + cost(j, i)
        // При равной цене — разрез позже: длинный показ первым, короткий хвост вторым, как читается фраза.
        if (c <= best[k]![i]!) {
          best[k]![i] = c
          from[k]![i] = j
        }
      }
    }
  }
  const chunks: string[][] = []
  for (let k = n, i = words.length; k > 0; k--) {
    const j = from[k]![i]!
    chunks.unshift(words.slice(j, i))
    i = j
  }
  return chunks
}

/**
 * Склеить неразрывным пробелом служебное слово со следующим и тире с предыдущим: если показ не влез в строку,
 * браузер перенесёт его между смысловыми кусками, а не оставит «в» или «—» висеть в конце строки. Только для
 * рисования: в данных показа пробелы обычные, по ним считаются слова и метки голоса.
 */
export function glueWeakWords(text: string): string {
  const words = text.split(' ')
  let out = ''
  words.forEach((word, i) => {
    if (i === 0) out = word
    else out += (isWeak(words[i - 1]!) || word === '—' || word === '–' ? '\u00a0' : ' ') + word
  })
  return out
}
