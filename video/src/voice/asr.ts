// Проверка озвучки распознаванием: Whisper слушает каждую реплику, а мы сравниваем услышанное с текстом. Ловит то,
// что модель озвучки делает молча: проглоченные и перепутанные слова, дочитанный хвост образца. Перенесено из lantern
// (tts/asr_check.py): там на 46 сценах так нашлись все пять сбоев синтеза. Распознаёт скрипт
// video/tools/speech_check.py; нормализация (asr-norm.ts), меры и порог — здесь, их видно тестам.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AsrLine, CheckVoice, VoiceLine, VoiceTrack } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { dropTailHallucinations, spokenTokens } from './asr-norm.ts'
import { loadLexicon, type LexiconTerm } from './phrases.ts'
import { SPEECH_SCRIPT, VIDEO_DIR } from './speech.ts'

/** Порог доли ошибок по буквам. 0,05 — из lantern: выше него на слух уже слышно не то слово. */
export const CER_MAX = 0.05
/** Столько слов текста подряд пропало — сбой синтеза, а не ошибка распознавания одного слова. */
export const MISSING_RUN_MAX = 3
/** Пропавшее слово из стольких букв (после нормализации) и длиннее — уже флаг само по себе. */
export const LOST_WORD_MIN = 3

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
 * Какие слова текста не слышны. Сравнение по буквам, а не по словам: «на конец» и «наконец», «А1» и «а один»
 * делят слова по-разному, а звучат одинаково. Буквы текста выравниваются с буквами услышанного (Левенштейн с
 * обратным проходом); слово пропало, если у него не нашлась пара больше чем половине букв. Число — если не
 * нашлась хоть одна цифра: «71» вместо «76» — уже другое число, а в уроке числа и есть смысл.
 */
export function lostWords(ref: string[], hyp: string[]): boolean[] {
  const r = [...ref.join('')]
  const h = [...hyp.join('')]
  const d = Array.from({ length: r.length + 1 }, (_, i) => Array.from({ length: h.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= r.length; i++) {
    for (let j = 1; j <= h.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1))
    }
  }
  const matched = Array<boolean>(r.length).fill(false)
  for (let i = r.length, j = h.length; i > 0 && j > 0; ) {
    if (r[i - 1] === h[j - 1] && d[i]![j] === d[i - 1]![j - 1]) (matched[i - 1] = true), i--, j--
    else if (d[i]![j] === d[i - 1]![j - 1]! + 1) i--, j--
    else if (d[i]![j] === d[i - 1]![j]! + 1) i--
    else j--
  }
  let at = 0
  return ref.map((word) => {
    const mine = matched.slice(at, (at += [...word].length))
    const missed = mine.filter((m) => !m).length
    return /^\d+$/.test(word) ? missed > 0 : missed * 2 > mine.length
  })
}

/** Самая длинная серия пропавших слов подряд. */
function longestRun(lost: boolean[]): number {
  let best = 0
  let run = 0
  for (const l of lost) best = Math.max(best, (run = l ? run + 1 : 0))
  return best
}

/**
 * Итог по реплике: текст и услышанное нормализуются одинаково (asr-norm.ts), с хвоста услышанного снимаются
 * известные галлюцинации, дальше CER по буквам без пробелов и пропавшие слова. Флаг — CER выше порога, или
 * пропал кусок (серия ≥ 3), или пропало хоть одно слово из трёх букв и длиннее, или не то число: после
 * нормализации Whisper на них уже не ошибается, значит, слово потерял голос. Предлоги и союзы в одну-две
 * буквы не флагуют сами по себе — их Whisper и сам глотает.
 */
export function judge(id: string, text: string, heard: string, lexicon: LexiconTerm[]): AsrLine {
  const ref = spokenTokens(text, lexicon)
  const hyp = dropTailHallucinations(ref, spokenTokens(heard, lexicon), lexicon)
  const c = Math.round(cer(ref.join(''), hyp.join('')) * 1000) / 1000
  const lostMask = lostWords(ref, hyp)
  const lost = ref.filter((_, i) => lostMask[i])
  const run = longestRun(lostMask)
  const word = lost.some((w) => /^\d+$/.test(w) || [...w].length >= LOST_WORD_MIN)
  return { id, heard, cer: c, missingRun: run, lost, flag: c > CER_MAX || run >= MISSING_RUN_MAX || word }
}

/** Реплика и её WAV в папке озвучки: озвучка обязана содержать каждую реплику. */
export function linesWithWav(lines: VoiceLine[], track: VoiceTrack, audioDir: string) {
  return lines.map((line) => {
    const clip = track.clips.find((c) => c.id === line.id)
    if (!clip) throw new Error(`реплика ${line.id}: её нет в озвучке`)
    return { line, wav: join(audioDir, clip.file) }
  })
}

export const checkVoice: CheckVoice = async (lines, track, audioDir, tools, run = spawnRun, lexicon?: LexiconTerm[]) => {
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
    const got: { lines: { id: string; heard: string }[] } = JSON.parse(await readFile(join(tmp, 'out.json'), 'utf8'))
    // Словарь — тот же, что у голоса: «SDK» в услышанном сравнивается с тем, как его прочёл диктор.
    const terms = lexicon ?? (await loadLexicon(job.language))
    const result = lines.map((line) => {
      const one = got.lines.find((l) => l.id === line.id)
      if (!one) throw new Error(`реплика ${line.id}: скрипт распознавания её не вернул`)
      return judge(line.id, line.text, one.heard, terms)
    })
    await writeFile(join(audioDir, 'asr.json'), JSON.stringify(result, null, 2) + '\n')
    return result
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
