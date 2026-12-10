// Текст реплики → фразы для голоса. Модель озвучки надёжна примерно до 20 секунд (≈ 40 слов), а средняя сцена —
// около 80 слов: целиком её отдавать нельзя, к концу длинного куска копятся каша, повторы и проглоченные слова.
import { readFile } from 'node:fs/promises'

/** Самое большее слов во фразе: 20 секунд при темпе 2,2 слова в секунду. */
const MAX_WORDS = 40

// Сокращения с точкой, после которых предложение не кончается, даже если дальше заглавная («напр. Python»).
// Список закрытый: чего в нём нет, то режет фразу. Ошибка стоит лишней паузы в голосе, а не потери слов.
// Нет «сек.», «мин.», «etc.» и одиночных букв-инициалов: ими предложение в тексте диктора часто и кончается.
const ABBREVIATIONS = new Set([
  'т.', 'е.', 'д.', 'п.', 'к.', 'т.е.', 'т.к.', 'т.д.', 'т.п.',
  'др.', 'пр.', 'см.', 'ср.', 'напр.', 'рис.', 'стр.', 'гл.', 'англ.', 'им.',
  'e.g.', 'i.e.', 'vs.',
])

/** Слово кончает предложение: знак конца, за ним, может быть, закрывающая кавычка или скобка. */
const ENDS_SENTENCE = /[.!?…][»")]*$/u
/** Строчная буква в начале слова: предложение так не начинается — значит, точка была не концом. */
const STARTS_LOWER = /^\p{Ll}/u

/**
 * Режет текст на фразы: по концу предложения, а предложение длиннее 40 слов — ещё и по запятым и тире.
 * Слова не теряются и не меняются: фразы через пробел дают исходный текст (с одиночными пробелами).
 */
export function splitPhrases(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const sentences: string[][] = []
  let current: string[] = []
  for (const [i, word] of words.entries()) {
    current.push(word)
    const next = words[i + 1]
    const end = ENDS_SENTENCE.test(word) && !ABBREVIATIONS.has(word.toLowerCase()) && (next === undefined || !STARTS_LOWER.test(next))
    if (end || next === undefined) {
      sentences.push(current)
      current = []
    }
  }
  return sentences.flatMap(splitLong).map((phrase) => phrase.join(' '))
}

/** Длинное предложение → куски по запятым и тире, затем соседние куски снова сливаются, пока влезают в 40 слов. */
function splitLong(sentence: string[]): string[][] {
  if (sentence.length <= MAX_WORDS) return [sentence]
  const pieces: string[][] = []
  let piece: string[] = []
  for (const word of sentence) {
    piece.push(word)
    // Тире стоит отдельным словом и остаётся в конце своего куска: модель читает его как паузу.
    if (word.endsWith(',') || word === '—' || word === '–') {
      pieces.push(piece)
      piece = []
    }
  }
  if (piece.length > 0) pieces.push(piece)
  // Слить обратно, иначе «раз, два, три» дало бы фразы по слову — модель плохо звучит на обрывках.
  const merged: string[][] = []
  for (const p of pieces) {
    const last = merged.at(-1)
    if (last && last.length + p.length <= MAX_WORDS) last.push(...p)
    else merged.push([...p])
  }
  return merged
}

/** Строка словаря «как написано → как читать». */
export interface LexiconTerm {
  written: string
  spoken: string
  note?: string
}

// Граница термина: рядом нет буквы, цифры или «_», и это не часть имени с точкой («Python.org», «Node.js»).
const BEFORE = String.raw`(?<![\p{L}\p{N}_]|[\p{L}\p{N}]\.)`
const AFTER = String.raw`(?![\p{L}\p{N}_]|\.[\p{L}\p{N}])`
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Заменить термины чтениями. Только целым словом: `Python` в «CPython» не трогаем. Обратная кавычка — не буква,
 * поэтому термин в кавычках тоже находится. Длинные термины раньше коротких: иначе `toml` съел бы
 * хвост `pyproject.toml`, и длинное чтение уже не нашлось бы.
 */
export function applyLexicon(text: string, lexicon: LexiconTerm[]): string {
  const longestFirst = [...lexicon].sort((a, b) => b.written.length - a.written.length)
  let result = text
  for (const term of longestFirst) {
    result = result.replace(termPattern(term.written), () => term.spoken) // функцией: знак «$» в чтении не должен значить подстановку
  }
  return result
}

/** Где термин словаря стоит в тексте целым словом — по тем же границам, что у замены; нужно и проверке текста. */
export const termPattern = (written: string) => new RegExp(BEFORE + escapeRegExp(written) + AFTER, 'gu')

/** Словарь языка из `video/lexicon/<язык>.json`. Файла нет — пустой словарь: текст идёт в голос как есть. */
export async function loadLexicon(language: string): Promise<LexiconTerm[]> {
  try {
    const file = await readFile(new URL(`../../lexicon/${language}.json`, import.meta.url), 'utf8')
    const lexicon: { terms: LexiconTerm[] } = JSON.parse(file)
    return lexicon.terms
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}
