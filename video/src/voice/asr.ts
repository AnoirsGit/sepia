// Проверка озвучки распознаванием: Whisper слушает каждую реплику, а мы сравниваем услышанное с текстом. Ловит то,
// что модель озвучки делает молча: проглоченные и перепутанные слова, дочитанный хвост образца. Перенесено из lantern
// (tts/asr_check.py): там на 46 сценах так нашлись все пять сбоев синтеза. Распознаёт и нормализует (числа словами)
// скрипт video/tools/speech_check.py; меры и порог считаются здесь — их видно тестам.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AsrLine, CheckVoice, VoiceLine, VoiceTrack } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { SPEECH_SCRIPT, VIDEO_DIR } from './speech.ts'

/** Порог доли ошибок по буквам. 0,05 — из lantern: выше него на слух уже слышно не то слово. */
export const CER_MAX = 0.05
/** Столько слов текста подряд пропало — сбой синтеза, а не ошибка распознавания одного слова. */
export const MISSING_RUN_MAX = 3

/** Расстояние Левенштейна: сколько вставок, удалений и замен превращают `a` в `b`. */
function distance<T>(a: T[], b: T[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]!
}

/** Доля ошибок по буквам (CER), как `jiwer.cer`: правки / длина текста. Пустой текст и пустое услышанное — 0. */
export function cer(ref: string, hyp: string): number {
  const r = [...ref]
  if (r.length === 0) return hyp.length === 0 ? 0 : 1
  return distance(r, [...hyp]) / r.length
}

/**
 * Самая длинная серия слов текста подряд, которых нет в услышанном: выравнивание по словам, и серия — это
 * подряд идущие удалённые или заменённые слова текста. Одно не так услышанное слово даёт 1, пропавший кусок — больше.
 */
export function missingRun(ref: string, hyp: string): number {
  const r = ref.split(' ').filter(Boolean)
  const h = hyp.split(' ').filter(Boolean)
  // d[i][j] — правок между первыми i словами текста и первыми j услышанного.
  const d = Array.from({ length: r.length + 1 }, (_, i) => Array.from({ length: h.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= r.length; i++) {
    for (let j = 1; j <= h.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1))
    }
  }
  // Обратный проход от конца: совпадение рвёт серию, удаление и замена слова текста её длят, вставка не трогает.
  let best = 0
  let run = 0
  for (let i = r.length, j = h.length; i > 0 || j > 0; ) {
    if (i > 0 && j > 0 && r[i - 1] === h[j - 1] && d[i]![j] === d[i - 1]![j - 1]) {
      run = 0
      i--, j--
    } else if (i > 0 && j > 0 && d[i]![j] === d[i - 1]![j - 1]! + 1) {
      best = Math.max(best, ++run)
      i--, j--
    } else if (i > 0 && d[i]![j] === d[i - 1]![j]! + 1) {
      best = Math.max(best, ++run)
      i--
    } else {
      j--
    }
  }
  return best
}

/** Итог по реплике из того, что вернул скрипт: нормализованные текст и услышанное. */
export function judge(id: string, heard: string, ref: string, hyp: string): AsrLine {
  const c = Math.round(cer(ref, hyp) * 1000) / 1000
  const run = missingRun(ref, hyp)
  return { id, heard, cer: c, missingRun: run, flag: c > CER_MAX || run >= MISSING_RUN_MAX }
}

/** Реплика и её WAV в папке озвучки: озвучка обязана содержать каждую реплику. */
export function linesWithWav(lines: VoiceLine[], track: VoiceTrack, audioDir: string) {
  return lines.map((line) => {
    const clip = track.clips.find((c) => c.id === line.id)
    if (!clip) throw new Error(`реплика ${line.id}: её нет в озвучке`)
    return { line, wav: join(audioDir, clip.file) }
  })
}

export const checkVoice: CheckVoice = async (lines, track, audioDir, tools, run = spawnRun) => {
  // Задание и ответ — во временной папке: папка озвучки уходит в рендер, лишнего в ней не нужно.
  const tmp = await mkdtemp(join(audioDir, '.asr-'))
  try {
    const job = {
      language: lines[0]?.language ?? 'ru',
      device: tools.device,
      lines: linesWithWav(lines, track, audioDir).map(({ line, wav }) => ({ id: line.id, text: line.text, wav })),
    }
    await writeFile(join(tmp, 'job.json'), JSON.stringify(job, null, 2) + '\n')
    await run(tools.python, [SPEECH_SCRIPT, 'asr', '--job', join(tmp, 'job.json'), '--out', join(tmp, 'out.json')], VIDEO_DIR)
    const got: { lines: { id: string; heard: string; ref: string; hyp: string }[] } = JSON.parse(await readFile(join(tmp, 'out.json'), 'utf8'))
    const result = lines.map((line) => {
      const one = got.lines.find((l) => l.id === line.id)
      if (!one) throw new Error(`реплика ${line.id}: скрипт распознавания её не вернул`)
      return judge(line.id, one.heard, one.ref, one.hyp)
    })
    await writeFile(join(audioDir, 'asr.json'), JSON.stringify(result, null, 2) + '\n')
    return result
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
