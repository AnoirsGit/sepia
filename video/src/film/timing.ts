// Когда появляется шаг кирпича и каким кеглем писать текст, чтобы он влез. Чистый расчёт без React и без `node:`:
// его зовут кадр в браузере, разбор (проверка `@слово`) и тесты.
//
// Шаги идут поровну по голосу сцены. Если у реплики есть метки слов (`--align`) и у шага стоит `@слово`, шаг встаёт
// на это слово. Меток нет (тишина, запись без выравнивания) — `@слово` молча не действует, шаги идут поровну: ролик
// собирается и без выравнивания, просто без точной привязки.
import type { CaptionCue } from '../contract.ts'

/** Слово для сравнения: без регистра, знаков и ударений `+`, ё → е. «Очередь,» и «очередь» — одно слово. */
export const normalizeWord = (word: string) => word.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '')

/** Слова текста диктора в том виде, в каком их сравнивает `@слово`. */
export const narrationWords = (narration: string) => narration.split(/\s+/).map(normalizeWord).filter(Boolean)

/** Слово, которое звучит, и кадр сцены, с которого оно звучит. */
export interface SpokenWord {
  word: string // уже нормализовано
  frame: number
}

/**
 * Слова сцены с кадрами — из субтитров: после `--align` у каждого показа есть кадр каждого слова. Хоть у одного
 * показа меток нет — привязки нет вовсе (пустой список): половина шагов на словах, половина наугад хуже, чем поровну.
 */
export function spokenWords(captions: CaptionCue[]): SpokenWord[] {
  const out: SpokenWord[] = []
  for (const cue of captions) {
    const words = cue.text.split(' ')
    if (!cue.words || cue.words.length !== words.length) return []
    words.forEach((word, i) => out.push({ word: normalizeWord(word), frame: cue.words![i] }))
  }
  return out
}

/** Окно, в котором шаги идут поровну: доли голоса сцены. */
export interface StepWindow {
  from: number // кадр первого шага
  to: number // кадр последнего шага
}

/** Шаг встаёт чуть раньше своего слова: глаз успевает за голосом, а не догоняет его. */
const LEAD_FRAMES = 3

/** Обычное окно шагов: с полсекунды до 75 % голоса — последний пункт успевают дочитать под голос. */
export const defaultWindow = (voiceFrames: number, fps: number): StepWindow => {
  const from = Math.min(Math.round(0.5 * fps), Math.floor(voiceFrames * 0.2))
  return { from, to: Math.max(from, Math.floor(voiceFrames * 0.75)) }
}

/**
 * Кадр появления каждого шага. `anchors[i]` — слово шага (`@слово`) или null.
 *
 * Слово ищется в звучащих словах по порядку: шаг 3 ищет своё слово после слова шага 2, так что одно и то же слово
 * в двух местах текста привязывает два шага к двум разным местам. Не нашлось (рилс обрезал сцену «до слов», меток
 * нет) — шаг без привязки. Шаги без привязки встают поровну: до первой привязанной — от начала окна, между
 * привязанными — поровну между ними, после последней — поровну до конца окна.
 */
export function stepFrames(anchors: (string | null)[], window: StepWindow, spoken: SpokenWord[]): number[] {
  const n = anchors.length
  const even = (i: number) => Math.round(n <= 1 ? window.from : window.from + ((window.to - window.from) * i) / (n - 1))
  const known: (number | null)[] = []
  let cursor = 0
  for (const anchor of anchors) {
    const want = anchor === null ? '' : normalizeWord(anchor)
    const index = want === '' ? -1 : spoken.findIndex((w, k) => k >= cursor && w.word === want)
    if (index === -1) known.push(null)
    else {
      known.push(Math.max(0, spoken[index].frame - LEAD_FRAMES))
      cursor = index + 1
    }
  }
  if (known.every((k) => k === null)) return anchors.map((_, i) => even(i))

  const out = [...known]
  let i = 0
  while (i < n) {
    if (out[i] !== null) {
      i++
      continue
    }
    let j = i
    while (j < n && known[j] === null) j++ // [i, j) — шаги без привязки подряд
    const run = j - i
    const left = i > 0 ? known[i - 1]! : null
    const right = j < n ? known[j]! : null
    for (let k = 0; k < run; k++) {
      if (left === null) out[i + k] = Math.round(window.from + ((right! - window.from) * k) / run)
      else {
        const end = right ?? Math.max(left, window.to)
        out[i + k] = Math.round(left + ((end - left) * (k + 1)) / (run + (right === null ? 0 : 1)))
      }
    }
    i = j
  }
  // Привязки идут по порядку текста, поэтому кадры уже не убывают; max — на случай окна уже первой привязки.
  for (let k = 1; k < n; k++) out[k] = Math.max(out[k]!, out[k - 1]!)
  return out as number[]
}

/** Номер текущего шага в кадре: последний, чей кадр уже наступил; -1 — ещё ни одного. */
export const currentStep = (starts: number[], frame: number) => starts.findLastIndex((start) => start <= frame)

// ───────────────────────────── кегль под коробку ─────────────────────────────
// Оценка по средней ширине буквы, без замеров: шрифт по умолчанию — Noto Sans (кириллица в нём на 0,55–0,6 кегля).
// Берём с запасом: лучше на шаг мельче, чем перенос посреди слова.

/** Сколько строк займёт текст кеглем `size` в ширину `width` (слова не рвутся). */
export function countLines(text: string, width: number, size: number, charWidth = 0.58): number {
  const perLine = Math.max(1, Math.floor(width / (size * charWidth)))
  let lines = 1
  let current = 0
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const n = word.length
    if (current === 0) current = n
    else if (current + 1 + n <= perLine) current += 1 + n
    else {
      lines++
      current = n
    }
    if (n > perLine) lines += Math.floor(n / perLine)
  }
  return lines
}

/**
 * Самый крупный кегль от `max` вниз до `min`, которым текст влезает в коробку; не влез и так — `min`. Самое длинное
 * слово должно влезть в строку целиком: браузер слово не рвёт, и «Очередь» шире узла вылезла бы за его край.
 */
export function fitText(text: string, width: number, height: number, max: number, min: number, lineHeight = 1.2, charWidth = 0.58): number {
  const step = Math.max(0.5, (max - min) / 20)
  const longest = Math.max(0, ...text.split(/\s+/).map((word) => word.length))
  for (let size = max; size > min; size -= step) {
    if (longest * size * charWidth > width) continue
    if (countLines(text, width, size, charWidth) * size * lineHeight <= height) return size
  }
  return min
}
