// Паузы в голосе — перенос из lantern (tts/synth.py: trim_edges, shape_inner, join_with_pauses; замер —
// lantern/docs/research/voice-owner-v2.md, раздел 4). Владелец слышал, что голос «слишком быстро останавливается»:
// F5 кончает фразу на последнем кадре, а склейка давала после неё всего 0,15 с. Здесь края каждой фразы
// обрезаются до речи, и паузы ставятся заново — между предложениями, на запятых и в конце реплики.
import type { PauseSettings } from '../contract.ts'
import { ENDS_SENTENCE } from './phrases.ts'

export type { PauseSettings }

/** Рецепт lantern «02 + паузы», подобран владельцем на слух. */
export const PAUSE_DEFAULTS: PauseSettings = { sentence: 0.65, comma: 0.2, scene: 0.3, pad: ' . . .' }

const HOP_S = 0.005 // шаг огибающей
const WIN_S = 0.02 // окно огибающей
const MIN_GAP_S = 0.12 // провал короче — смычка согласного, а не пауза
const INNER_SENT = /[.!?…]+[»")]*\s+\S/gu // конец предложения внутри куска
const INNER_MARK = /[,;:—–]/gu // знаки, на которых в речи слышна пауза

/**
 * Огибающая в дБ с шагом 5 мс по окну 20 мс и порог тишины: на 40 дБ ниже громкой речи (95-й процентиль). Порог
 * от громкости самой фразы, а не постоянный: у тихой и громкой фразы тишина тогда находится одинаково.
 */
function level(x: Float32Array, rate: number) {
  const hop = Math.round(rate * HOP_S)
  const win = Math.round(rate * WIN_S)
  // Сумма квадратов нарастающим итогом: энергия любого окна — разность двух чисел, без второго цикла.
  const sums = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) sums[i + 1] = sums[i]! + x[i]! * x[i]!
  const n = x.length >= win ? 1 + Math.floor((x.length - win) / hop) : 1
  const db = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    const a = k * hop
    const b = Math.min(x.length, a + win)
    const rms = Math.sqrt((sums[b]! - sums[a]!) / Math.max(1, b - a) + 1e-12)
    db[k] = 20 * Math.log10(rms + 1e-9)
  }
  return { db, hop, threshold: percentile(db, 95) - 40 }
}

/** Процентиль как у numpy по умолчанию: линейно между соседними значениями. */
function percentile(values: Float64Array, p: number): number {
  const sorted = Float64Array.from(values).sort()
  const at = (p / 100) * (sorted.length - 1)
  const lo = Math.floor(at)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo)
}

/** Края — в ноль за 5 мс спереди и 20 мс сзади: обрезанный звук иначе щёлкает. */
function fade(x: Float32Array, rate: number): Float32Array {
  const out = Float32Array.from(x)
  const a = Math.min(Math.round(rate * 0.005), out.length)
  const b = Math.min(Math.round(rate * 0.02), out.length)
  for (let i = 0; i < a; i++) out[i]! *= a > 1 ? i / (a - 1) : 0
  for (let i = 0; i < b; i++) out[out.length - 1 - i]! *= b > 1 ? i / (b - 1) : 0
  return out
}

/** Срезать тишину по краям фразы: до первого звука и после последнего, с запасом 0,02 с спереди и 0,1 с сзади. */
export function trimEdges(x: Float32Array, rate: number): Float32Array {
  const { db, hop, threshold } = level(x, rate)
  const first = db.findIndex((v) => v > threshold)
  if (first < 0) return x
  const last = db.findLastIndex((v) => v > threshold)
  const a = Math.max(0, first * hop - Math.round(rate * 0.02))
  // Сзади — окно последнего громкого кадра (0,02) и ещё 0,08 на затухание.
  const b = Math.min(x.length, last * hop + Math.round(rate * 0.02) + Math.round(rate * 0.08))
  return fade(x.subarray(a, b), rate)
}

/**
 * Паузы внутри фразы. Самые длинные провалы — границы предложений (если во фразе их несколько) и знаки. Границе
 * предложений ставится ровно `sentence`; провалу на знаке — не короче `comma`; любой другой провал — не длиннее
 * 0,8 × `sentence`, чтобы пауза посреди фразы не оказалась длиннее паузы между фразами. Какой провал на каком знаке,
 * узнаётся по длине, а не по месту: выравнивания слов здесь нет (так же в lantern).
 */
export function shapeInner(x: Float32Array, rate: number, text: string, pause: PauseSettings): Float32Array {
  const sentences = text.match(INNER_SENT)?.length ?? 0
  const marks = text.match(INNER_MARK)?.length ?? 0
  const { db, hop, threshold } = level(x, rate)
  const runs: [number, number][] = []
  for (let i = 0; i < db.length; ) {
    if (db[i]! >= threshold) {
      i++
      continue
    }
    let j = i
    while (j < db.length && db[j]! < threshold) j++
    // Только провалы между звуками: тишина по краям — дело trimEdges.
    if (i > 0 && j < db.length && (j - i) * hop >= Math.round(rate * MIN_GAP_S)) runs.push([i * hop, j * hop])
    i = j
  }
  if (runs.length === 0) return x

  const byLength = [...runs].sort((p, q) => q[1] - q[0] - (p[1] - p[0]))
  const sentenceGaps = new Set(byLength.slice(0, sentences).filter(([a, b]) => b - a >= Math.round(rate * 0.2)))
  const markGaps = new Set(byLength.filter((r) => !sentenceGaps.has(r)).slice(0, marks))
  const cap = Math.max(pause.comma, 0.8 * pause.sentence)

  const out: Float32Array[] = []
  let pos = 0
  for (const run of runs) {
    const [a, b] = run
    const cur = (b - a) / rate
    const want = sentenceGaps.has(run) ? pause.sentence : Math.min(markGaps.has(run) ? Math.max(cur, pause.comma) : cur, cap)
    const mid = Math.floor((a + b) / 2)
    if (want > cur + 0.005) {
      // Раздвинуть: тишина — в середину провала, где звука точно нет.
      out.push(x.subarray(pos, mid), new Float32Array(Math.round(rate * (want - cur))))
      pos = mid
    } else if (want < cur - 0.005) {
      // Сжать: вырезать середину провала.
      const cut = Math.floor(Math.round(rate * (cur - want)) / 2)
      out.push(x.subarray(pos, mid - cut))
      pos = mid + cut
    }
  }
  out.push(x.subarray(pos))
  return concat(out)
}

/**
 * Реплика из фраз: 0,05 с в начале, у каждой фразы края обрезаны и паузы внутри заданы; после фразы, которая кончает
 * предложение, — `sentence`, после куска длинного предложения (резали по запятой или тире) — `comma`; в конце — `scene`.
 * `texts` — тексты фраз без хвоста `pad`: точки хвоста иначе считались бы концами предложений.
 */
export function joinWithPauses(chunks: Float32Array[], texts: string[], rate: number, pause: PauseSettings): Float32Array {
  const parts: Float32Array[] = [new Float32Array(Math.round(rate * 0.05))]
  for (const [i, chunk] of chunks.entries()) {
    const text = texts[i] ?? ''
    parts.push(shapeInner(trimEdges(chunk, rate), rate, text, pause))
    if (i < chunks.length - 1) parts.push(new Float32Array(Math.round(rate * (ENDS_SENTENCE.test(text) ? pause.sentence : pause.comma))))
  }
  parts.push(new Float32Array(Math.round(rate * pause.scene)))
  return concat(parts)
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
