// Проверка текста диктора до синтеза: что ESpeech прочтёт не так и как это переписать. Опыт lantern и первого
// ролика sepia: цифр модель не читает («10:00», «-2» пропадали), «восемь и восемь десятых» звучало неправильно,
// «пэ» читалось как «по», латиница без словаря — каша, длинный урок не влезает в десять минут.
// Правила — чистые функции «текст → замечания»: модель не нужна, проверяются тестом на строках.
// Термины из словаря (`video/lexicon/<язык>.json`) — не замечание: голос получит их чтение, как при синтезе.
import type { LessonManifest } from '../contract.ts'
import { RULES } from '../check/rules.ts'
import { narrationWords } from '../film/timing.ts'
import { termPattern, type LexiconTerm } from '../voice/phrases.ts'
import { cardinal, decimalWords, percentWord, yearOrdinal, type YearCase } from './numbers.ts'

export type LintKind = 'digits' | 'decimal' | 'latin' | 'code' | 'symbol' | 'abbr' | 'letter' | 'sentence' | 'tempo' | 'length'

/** Названия видов замечаний — для вывода и таблиц. */
export const KIND_LABEL: Record<LintKind, string> = {
  digits: 'цифры',
  decimal: 'дроби «и»',
  latin: 'латиница',
  code: 'код',
  symbol: 'знаки',
  abbr: 'аббревиатуры',
  letter: 'буквы',
  sentence: 'длинные фразы',
  tempo: 'темп',
  length: 'длина',
}

export interface LintFinding {
  /** Номер сцены; null — замечание ко всему уроку (длина). */
  scene: number | null
  kind: LintKind
  /** fail — ESpeech точно прочтёт не так; warn — послушать или поправить по вкусу. */
  verdict: 'fail' | 'warn'
  /** Что именно в тексте. */
  text: string
  /** Позиция `text` в тексте диктора сцены — для автозамены. */
  at: number
  /** Что не так. */
  message: string
  /** Как переписать. */
  suggestion: string
  /** Безопасная автозамена (флаг `--fix`): только там, где форма не зависит от падежа. */
  fix?: { from: string; to: string }
}

export interface LintOptions {
  /** Потолок слов на урок. 1200 — потолок lantern для глав курса «до 10 минут»; агенты в него упирались. */
  maxWords: number
  /** Длинное предложение, слов. lantern держал 20; в атласе 9 из 10 фраз короче 17, длиннее 25 — лишь 1 %. */
  sentenceWords: number
  /** Темп ESpeech, слов в минуту: замер первого ролика sepia — 12 сцен, 909 слов за 442 с ≈ 123. */
  wordsPerMinute: number
  /** Коридор темпа сцены по заявленным секундам — тот же, что у проверки готового ролика. */
  tempo: readonly [number, number]
}

export const LINT_DEFAULTS: LintOptions = { maxWords: 1200, sentenceWords: 25, wordsPerMinute: 123, tempo: RULES.wordsPerMinute }

const ACUTE = '́'
const LEXICON_HINT = 'video/lexicon/ru.json'

// ── Как сказать по буквам ────────────────────────────────────────────────────────────────────────────────

const LATIN_LETTERS: Record<string, string> = {
  A: 'эй', B: 'би', C: 'си', D: 'ди', E: 'и', F: 'эф', G: 'джи', H: 'эйч', I: 'ай', J: 'джей', K: 'кей', L: 'эл', M: 'эм',
  N: 'эн', O: 'оу', P: 'пи', Q: 'кью', R: 'ар', S: 'эс', T: 'ти', U: 'ю', V: 'ви', W: 'дабл-ю', X: 'экс', Y: 'уай', Z: 'зед',
}
const CYRILLIC_LETTERS: Record<string, string> = {
  А: 'а', Б: 'бэ', В: 'вэ', Г: 'гэ', Д: 'дэ', Е: 'е', Ё: 'ё', Ж: 'жэ', З: 'зэ', И: 'и', Й: 'й', К: 'ка', Л: 'эл', М: 'эм',
  Н: 'эн', О: 'о', П: 'пэ', Р: 'эр', С: 'эс', Т: 'тэ', У: 'у', Ф: 'эф', Х: 'ха', Ц: 'цэ', Ч: 'чэ', Ш: 'ша', Щ: 'ща', Ы: 'ы',
  Э: 'э', Ю: 'ю', Я: 'я',
}
// Аббревиатуры, которые говорят словом, а не по буквам.
const SAID_AS_WORD = new Set(['НАТО', 'ШОС', 'БРИКС', 'ОПЕК', 'МИД', 'ВУЗ', 'ГОСТ', 'СМИ', 'ОМОН', 'НИИ', 'ТАСС', 'ЕАЭС'])

/** Ударение — на последнюю букву-слог: так говорят аббревиатуры («эс-кью-э́л», «вэ-вэ-пэ́»). */
function stressLast(names: string[]): string {
  const last = names.at(-1)!
  const vowels = [...last.matchAll(/[аеёиоуыэюя]/g)]
  // «дабл-ю» и «уай» — ударение на последний гласный, у остальных — на первый.
  const pick = last === 'дабл-ю' || last === 'уай' ? vowels.at(-1) : vowels[0]
  if (pick && !last.includes('ё')) names[names.length - 1] = last.slice(0, pick.index! + 1) + ACUTE + last.slice(pick.index! + 1)
  return names.join('-')
}

/** Латинская аббревиатура по буквам: «SQL» → «эс-кью-э́л»; цифры — словами. */
export function spellLetters(abbr: string): string {
  const names = [...abbr.toUpperCase()].flatMap((ch) => (LATIN_LETTERS[ch] ? [LATIN_LETTERS[ch]] : /\d/.test(ch) ? [cardinal(Number(ch))] : []))
  return stressLast(names)
}

function spellCyrillic(abbr: string): string {
  return stressLast([...abbr].map((ch) => CYRILLIC_LETTERS[ch] ?? ch.toLowerCase()))
}

// Черновик транслита слова: грубые правила английского чтения. Только подсказка — проверять на слух.
const DIGRAPHS: [RegExp, string][] = [
  // «Немая e» после согласной удлиняет гласную: time → тайм, make → мейк, code → коуд.
  [/a[iy]/g, 'ей'], [/ea/g, 'и'], [/ee/g, 'и'],
  [/i([bcdfgklmnprstvz])e(?=$|[aeoul]|s$)/g, 'ай$1'], [/a([bcdfgklmnprstvz])e(?=$|[aeoul]|s$)/g, 'ей$1'],
  [/o([bcdfgklmnprstvz])e(?=$|[aeoul]|s$)/g, 'оу$1'], [/u([bcdfgklmnprstvz])e(?=$|[aeoul]|s$)/g, 'ю$1'],
  [/([bcdfgklmnprstvz])\1/g, '$1'], [/^e/g, 'э'], [/^a(?=[^aeiouy])/g, 'э'], [/ie/g, 'и'], [/igh/g, 'ай'],
  [/tion/g, 'шн'], [/sh/g, 'ш'], [/ch/g, 'ч'], [/th/g, 'т'], [/ph/g, 'ф'], [/ck/g, 'к'], [/qu/g, 'кв'], [/oo/g, 'у'],
  [/ey/g, 'ей'], [/ou/g, 'ау'], [/ow/g, 'оу'], [/c(?=[eiy])/g, 'с'],
  [/^y/g, 'й'], [/x/g, 'кс'], [/j/g, 'дж'], [/(?<=..[^aeiouy])e$/g, ''],
]
const SINGLE: Record<string, string> = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п',
  q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', y: 'и', z: 'з',
}

/** Как сказать латинский токен: аббревиатуру — по буквам, слово — черновым транслитом, части — через дефис. */
export function draftReading(token: string): string {
  const parts = token
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[\s_.\-']+/)
    .filter(Boolean)
  return parts
    .map((part) => {
      if (/^\d+$/.test(part)) return cardinal(Number(part))
      // Без гласных («ssh», «rm») слово не прочесть — только по буквам.
      if ((part === part.toUpperCase() && part.length <= 6) || !/[aeiouy]/i.test(part)) return spellLetters(part)
      let word = part.toLowerCase()
      for (const [re, to] of DIGRAPHS) word = word.replace(re, to)
      return [...word].map((ch) => SINGLE[ch] ?? (/\d/.test(ch) ? ` ${cardinal(Number(ch))} ` : ch)).join('').trim()
    })
    .join('-')
}

const isAbbr = (token: string) => /^[A-Z0-9]+$/.test(token) && /[A-Z]/.test(token) && token.length <= 6

// ── Проверка одного текста ───────────────────────────────────────────────────────────────────────────────

/**
 * Текст с «закрытыми» местами. Закрытое заменяется буквой «щ» той же длины: позиции не сдвигаются, а соседние
 * правила видят на этом месте слово — «SHA-256» после словаря не превращается в «минус двести пятьдесят шесть».
 */
class Masked {
  text: string
  constructor(text: string) {
    this.text = text
  }
  hide(at: number, length: number, mask = 'щ') {
    this.text = this.text.slice(0, at) + mask.repeat(length) + this.text.slice(at + length)
  }
  covered(at: number, length: number) {
    return /^щ+$/.test(this.text.slice(at, at + length)) && length > 0
  }
}

type Draft = Omit<LintFinding, 'scene'>

function hideLexicon(masked: Masked, lexicon: LexiconTerm[]) {
  // Длинные термины раньше коротких — как при замене: «pyproject.toml» целиком, а не «toml».
  for (const term of [...lexicon].sort((a, b) => b.written.length - a.written.length)) {
    for (const m of [...masked.text.matchAll(termPattern(term.written))]) masked.hide(m.index!, m[0].length)
  }
}

function caseOf(word: string | undefined, suffix: string | undefined): YearCase {
  if (word === 'году' || suffix === 'м') return 'prep'
  if (word === 'года' || suffix === 'го') return 'gen'
  return 'nom'
}

const CASE_HINT = 'проверь падеж: «до пятнадцати», «о пятнадцати»'

// После этих слов число стоит не в именительном падеже («до десяти ноль-ноль», «с восьми целых»): автозамена
// именительным была бы ошибкой, поэтому там — только подсказка.
const OBLIQUE = new Set([
  'с', 'со', 'до', 'от', 'из', 'у', 'около', 'без', 'для', 'к', 'ко', 'о', 'об', 'при', 'по', 'свыше', 'более', 'менее',
  'больше', 'меньше', 'выше', 'ниже', 'против', 'вместо', 'кроме', 'после', 'среди', 'между', 'над', 'под', 'перед', 'за',
])
/** Слово перед позицией — без знаков. */
const wordBefore = (text: string, at: number) => /(\p{L}+)[^\p{L}]*$/u.exec(text.slice(0, at))?.[1]?.toLowerCase()
const caseFree = (text: string, at: number) => !OBLIQUE.has(wordBefore(text, at) ?? '')

/** Числа: время, годы, дроби, версии, минус, проценты, просто числа. Каждое найденное закрывается. */
function numbers(masked: Masked, out: Draft[]) {
  const rule = (re: RegExp, make: (m: RegExpExecArray) => Omit<Draft, 'at' | 'text' | 'kind' | 'verdict'> & { text?: string; kind?: LintKind }) => {
    for (const m of [...masked.text.matchAll(re)]) {
      const made = make(m as RegExpExecArray)
      const text = made.text ?? m[0]
      const at = m.index! + m[0].indexOf(text)
      out.push({ kind: made.kind ?? 'digits', verdict: 'fail', text, at, message: made.message, suggestion: made.suggestion, fix: made.fix })
      masked.hide(at, text.length)
    }
  }
  const DIGITS = 'ESpeech не читает цифры'
  const safe = (m: RegExpExecArray, to: string) => (caseFree(masked.text, m.index!) ? { fix: { from: m[0], to } } : {})

  rule(/(?<![\p{L}\p{N}])(\p{L}+) и (\p{L}+ (?:десятых|сотых|тысячных|десятой|сотой))/gu, (m) => {
    const whole = m[1]
    const lower = whole.toLowerCase()
    const one = ['один', 'одна'].includes(lower) ? (whole[0] === whole[0].toUpperCase() ? 'Одна' : 'одна') + ' целая' : lower === 'одной' ? `${whole} целой` : `${whole} целых`
    const to = `${one} ${m[2]}`
    return {
      kind: 'decimal',
      message: '«и» в дроби звучит как два числа подряд',
      suggestion: `скажи «${to}» или перефразируй («почти девять»)`,
      fix: { from: m[0], to },
    }
  })
  rule(/(?<![\p{N}\p{L}])((?:1[89]|2[01])\d\d)(?:(\s+)(год|году|года)|-(го|м|й))(?![\p{L}\p{N}])/gu, (m) => {
    const to = yearOrdinal(Number(m[1]), caseOf(m[3], m[4])) + (m[3] ? `${m[2]}${m[3]}` : '')
    return { message: DIGITS, suggestion: `«${to}»`, fix: { from: m[0], to } }
  })
  rule(/(?<![\p{N}:.])(\d{1,2}):(\d{2})(?![\p{N}:])/gu, (m) => {
    const h = Number(m[1])
    const min = Number(m[2])
    if (h > 24 || min > 59) return { message: DIGITS, suggestion: 'скажи словами' }
    const to = `${cardinal(h)} ${min === 0 ? 'ноль-ноль' : min < 10 ? `ноль ${cardinal(min)}` : cardinal(min)}`
    return { message: `${DIGITS}: время`, suggestion: caseFree(masked.text, m.index!) ? `«${to}»` : `«${to}» — ${CASE_HINT}`, ...safe(m, to) }
  })
  rule(/(?<![\p{N}.])\d+(?:\.\d+){2,}(?![\p{N}])/gu, (m) => ({
    message: `${DIGITS}: версия или адрес`,
    suggestion: `«${m[0].split('.').map((n) => cardinal(Number(n))).join(' точка ')}» — или обойдись без номера`,
  }))
  rule(/(?<![\p{N},])(\d+)\s?[–—-]\s?(\d+)(\s?%)?(?![\p{N},.])/gu, (m) => ({
    message: `${DIGITS}: диапазон`,
    suggestion: `«от ${cardinal(Number(m[1]))} до ${cardinal(Number(m[2]))}${m[3] ? ' процентов' : ''}» — числа в родительный падеж («от пяти до десяти»)`,
  }))
  rule(/(?<![\p{N},])(\d+),(\d+)(\s?%)?(?![\p{N}])/gu, (m) => {
    const to = decimalWords(m[1], m[2]) + (m[3] ? ` ${percentWord(m[0])}` : '')
    return { message: `${DIGITS}: дробь`, suggestion: `«${to}» или округли, если точность не важна${caseFree(masked.text, m.index!) ? '' : ` — ${CASE_HINT}`}`, ...safe(m, to) }
  })
  rule(/(?<![\p{N}.])(\d+)\.(\d+)(?![\p{N}])/gu, (m) => ({
    message: `${DIGITS}: версия или дробь`,
    suggestion: `версия — «${cardinal(Number(m[1]))} точка ${cardinal(Number(m[2]))}», число — «${decimalWords(m[1], m[2])}»`,
  }))
  rule(/(?<![\p{L}\p{N}])[−-](\d+)(?![\p{N}]|[.,]\d)/gu, (m) => {
    const to = `минус ${cardinal(Number(m[1]))}`
    return { message: `${DIGITS}: минус выпадает`, suggestion: `«${to}»`, ...safe(m, to) }
  })
  rule(/(?<![\p{N}])(\d{1,3}(?:[   ]\d{3})+|\d+)(\s?%)?/gu, (m) => {
    const n = Number(m[1].replace(/\D/g, ''))
    const words = cardinal(n) + (m[2] ? ` ${percentWord(m[1])}` : '')
    return { message: m[2] ? `${DIGITS}, «%» тоже` : DIGITS, suggestion: `«${words}» — ${CASE_HINT}` }
  })
}

const SYMBOLS: Record<string, { say: string; fix?: string }> = {
  '%': { say: '«процентов» (форма — по числу)' },
  '№': { say: '«номер»', fix: 'номер' },
  '/': { say: '«или», «из» («восемь из десяти») или «на»' },
  '+': { say: '«плюс» или «и»' },
  '=': { say: '«равно» — или скажи смысл' },
  '→': { say: '«дальше», «в», «становится»' },
  '←': { say: '«из», «обратно»' },
  '&': { say: '«и»' },
  '@': { say: 'словами: «пасс эт кей» — или смысл («доля удачных из трёх попыток»)' },
  '*': { say: 'смысл без знака' },
  '~': { say: '«около» или «домашняя папка»' },
  '$': { say: '«долларов» после числа' },
  '€': { say: '«евро»' },
  '₽': { say: '«рублей»' },
  '<': { say: '«меньше»' },
  '>': { say: '«больше»' },
  '#': { say: '«номер» или «решётка»' },
  '|': { say: 'смысл без знака' },
  '\\': { say: 'смысл без знака' },
  '^': { say: '«в степени»' },
}

function symbols(masked: Masked, out: Draft[]) {
  const re = new RegExp(`[${Object.keys(SYMBOLS).join('').replace(/[\\\]^-]/g, '\\$&')}]`, 'gu')
  for (const m of [...masked.text.matchAll(re)]) {
    const { say, fix } = SYMBOLS[m[0]]
    out.push({ kind: 'symbol', verdict: 'fail', text: m[0], at: m.index!, message: 'знак ESpeech не произносит — смысл пропадёт', suggestion: say, ...(fix ? { fix: { from: m[0], to: fix } } : {}) })
  }
}

// Токен с латиницей: «Q4_K_M», «o1-mini», «8B», «Node.js». Ведущие цифры — часть токена («5xx», «8B»).
const LATIN_TOKEN = /(?<![\p{L}\p{N}_])[0-9]*[A-Za-z][A-Za-z0-9_]*(?:[.\-'][A-Za-z0-9_]+)*/gu
const SCALE_SUFFIX: Record<string, string> = { B: 'миллиардов', M: 'миллионов', K: 'тысяч', k: 'тысяч' }

function latin(masked: Masked, out: Draft[]) {
  for (const m of [...masked.text.matchAll(LATIN_TOKEN)]) {
    const token = m[0]
    const scale = /^(\d+)([BMKk])$/.exec(token)
    if (scale) {
      out.push({
        kind: 'digits', verdict: 'fail', text: token, at: m.index!, message: 'ESpeech не читает цифры и латиницу',
        suggestion: `«${cardinal(Number(scale[1]))} ${SCALE_SUFFIX[scale[2]]}» (параметров, токенов — что считаешь)`,
      })
    } else {
      const reading = draftReading(token)
      out.push({
        kind: 'latin', verdict: 'fail', text: token, at: m.index!,
        message: 'латиницы нет в словаре — ESpeech прочтёт кашей или пропустит',
        suggestion: `русское слово, если есть; иначе в ${LEXICON_HINT}: «${token}» → «${reading}»${isAbbr(token) ? '' : ' (черновик — послушать)'}`,
      })
    }
    masked.hide(m.index!, token.length)
  }
}

function cyrillic(masked: Masked, out: Draft[]) {
  for (const m of [...masked.text.matchAll(/(?<![\p{L}\p{M}])[А-ЯЁ]{2,6}(?![\p{L}\p{M}])/gu)]) {
    const abbr = m[0]
    // «ДАННЫХ» заглавными — это выделенное слово, а не аббревиатура: у аббревиатур так много гласных не бывает.
    if (abbr.length >= 5 && (abbr.match(/[АЕЁИОУЫЭЮЯ]/g) ?? []).length >= 2 && !SAID_AS_WORD.has(abbr)) continue
    const word = SAID_AS_WORD.has(abbr)
    out.push({
      kind: 'abbr', verdict: 'warn', text: abbr, at: m.index!,
      message: word ? 'аббревиатура словом — заглавными ESpeech может прочесть по буквам' : 'заглавные буквы ESpeech читает как попало',
      suggestion: word
        ? `в ${LEXICON_HINT}: «${abbr}» → «${abbr.toLowerCase()}» с ударением; послушать`
        : `в ${LEXICON_HINT}: «${abbr}» → «${spellCyrillic(abbr)}» — или полным словом, если коротко`,
    })
    masked.hide(m.index!, abbr.length)
  }
  // «пэ» без ударения ESpeech читал «по» (lantern, «Пэ-пятьдесят»): ударение снимает догадку RUAccent.
  for (const m of [...masked.text.matchAll(/(?<![\p{L}\p{M}])[ПпБбВвГгДдТтЗзЦцЧчЖж]э(?![\p{L}\p{M}])/gu)]) {
    const to = m[0] + ACUTE
    out.push({
      kind: 'letter', verdict: 'warn', text: m[0], at: m.index!,
      message: 'буква без ударения: «пэ» ESpeech читал как «по»',
      suggestion: `«${to}» (ударение знаком U+0301; в голос уйдёт как «+»)`,
      fix: { from: m[0], to },
    })
  }
}

function sentences(text: string, options: LintOptions, out: Draft[]) {
  let at = 0
  for (const sentence of text.split(/(?<=[.!?…][»")]*)\s+/u)) {
    const start = text.indexOf(sentence, at)
    at = start + sentence.length
    const count = narrationWords(sentence).length
    if (count <= options.sentenceWords) continue
    out.push({
      kind: 'sentence', verdict: 'warn', text: sentence.split(/\s+/).slice(0, 6).join(' ') + ' …', at: start,
      message: `предложение на ${count} слов (порог ${options.sentenceWords})`,
      suggestion: 'разбей на два-три: ESpeech читает по предложениям, к концу длинного копятся каша и повторы',
    })
  }
}

/** Код в обратных кавычках: одно слово — это термин (дальше его проверит правило латиницы), остальное — код. */
function code(text: string, masked: Masked, out: Draft[]) {
  for (const m of [...text.matchAll(/`([^`]+)`/g)]) {
    const inner = m[1]
    const innerAt = m.index! + 1
    // Кавычки голос не читает (они снимаются перед синтезом): пробел, а не «щ» — слово внутри остаётся словом.
    masked.hide(m.index!, 1, ' ')
    masked.hide(innerAt + inner.length, 1, ' ')
    if (masked.covered(innerAt, inner.length)) continue // весь в словаре
    if (/^[0-9]*[A-Za-z][\w-]*$/.test(inner) || /^[\d\s.,:%−-]+$/.test(inner)) continue
    out.push({
      kind: 'code', verdict: 'fail', text: inner, at: innerAt,
      message: 'код в тексте диктора — ESpeech прочтёт его по знакам',
      suggestion: 'скажи, что код делает («запусти тесты», а не «пайтест минус экс»); сам код покажет кадр. Нужно имя — одно слово, и в словарь',
    })
    masked.hide(innerAt, inner.length)
  }
}

/** Замечания к тексту диктора одной сцены, по порядку в тексте. */
export function lintNarration(text: string, lexicon: LexiconTerm[], options: LintOptions = LINT_DEFAULTS): LintFinding[] {
  const masked = new Masked(text)
  hideLexicon(masked, lexicon)
  const out: Draft[] = []
  code(text, masked, out)
  latin(masked, out)
  numbers(masked, out)
  symbols(masked, out)
  cyrillic(masked, out)
  sentences(text, options, out)
  return out.sort((a, b) => a.at - b.at).map((f) => ({ scene: null, ...f }))
}

// ── Урок целиком ─────────────────────────────────────────────────────────────────────────────────────────

export interface LessonLint {
  id: string
  scenes: number
  words: number
  /** Оценка длины голосом ESpeech, секунды. */
  seconds: number
  findings: LintFinding[]
}

const minutes = (seconds: number) => (seconds / 60).toFixed(1).replace('.', ',')

export function lintLesson(manifest: LessonManifest, lexicon: LexiconTerm[], options: LintOptions = LINT_DEFAULTS): LessonLint {
  const findings: LintFinding[] = []
  let words = 0
  const [low, high] = options.tempo
  for (const scene of manifest.scenes) {
    findings.push(...lintNarration(scene.narration, lexicon, options).map((f) => ({ ...f, scene: scene.number })))
    const count = narrationWords(scene.narration).length
    words += count
    // Темп по заявленным секундам: сцена с 120 словами «на 40 сек» голосом выйдет почти на минуту.
    const claimed = Math.round((count / scene.claimedSeconds) * 60)
    if (claimed < low || claimed > high) {
      const voiced = Math.round((count / options.wordsPerMinute) * 60)
      findings.push({
        scene: scene.number, kind: 'tempo', verdict: 'warn', text: `${scene.claimedSeconds} сек`, at: 0,
        message: `${count} слов на ${scene.claimedSeconds} сек — ${claimed} слов в минуту, коридор ${low}–${high}`,
        suggestion: `голосом (≈ ${options.wordsPerMinute} слов в минуту) выйдет ≈ ${voiced} сек: ${claimed > high ? 'сократи текст' : 'добавь мысль'} или поставь «${voiced} сек»`,
      })
    }
  }
  const seconds = Math.round((words / options.wordsPerMinute) * 60)
  if (words > options.maxWords) {
    findings.push({
      scene: null, kind: 'length', verdict: 'warn', text: `${words} слов`, at: 0,
      message: `${words} слов ≈ ${minutes(seconds)} мин голосом; потолок ${options.maxWords} (≈ ${minutes((options.maxWords / options.wordsPerMinute) * 60)} мин)`,
      suggestion: 'сократи или раздели на два ролика; потолок — флаг --max-words',
    })
  }
  return { id: manifest.id, scenes: manifest.scenes.length, words, seconds, findings }
}

// ── Автозамена в копию ───────────────────────────────────────────────────────────────────────────────────

const applyAt = (text: string, fixes: LintFinding[]) =>
  [...fixes].sort((a, b) => b.at - a.at).reduce((t, f) => t.slice(0, f.at) + f.fix!.to + t.slice(f.at + f.fix!.from.length), text)

/**
 * Урок с безопасными заменами — только в ячейках «Текст диктора»; иллюстрации, код и текст урока не трогаются.
 * Фраза «до слов «…»» в нарезке правится теми же заменами, иначе рилс потерял бы место разреза.
 */
export function fixLesson(markdown: string, manifest: LessonManifest, lexicon: LexiconTerm[], options: LintOptions = LINT_DEFAULTS): { markdown: string; applied: LintFinding[] } {
  const applied: LintFinding[] = []
  const pairs = new Map<number, LintFinding[]>()
  let result = markdown
  let cursor = markdown.lastIndexOf('<summary>Для видео')
  for (const scene of manifest.scenes) {
    const fixes = lintNarration(scene.narration, lexicon, options).filter((f) => f.fix).map((f) => ({ ...f, scene: scene.number }))
    if (fixes.length === 0) continue
    const row = `| ${scene.narration} |`
    const at = result.indexOf(row, cursor)
    if (at === -1) throw new Error(`сцена ${scene.number}: не нашёл строку текста диктора в уроке`)
    const fixed = `| ${applyAt(scene.narration, fixes)} |`
    result = result.slice(0, at) + fixed + result.slice(at + row.length)
    cursor = at + fixed.length
    applied.push(...fixes)
    pairs.set(scene.number, fixes)
  }
  const reels = result.lastIndexOf('**Нарезка на рилсы.**')
  if (reels !== -1) {
    const tail = result.slice(reels).replace(/(\d+) \(до слов «(.+?)»\)/g, (whole, n: string, until: string) => {
      const fixes = pairs.get(Number(n)) ?? []
      const next = fixes.reduce((u, f) => u.split(f.fix!.from).join(f.fix!.to), until)
      return `${n} (до слов «${next}»)`
    })
    result = result.slice(0, reels) + tail
  }
  return { markdown: result, applied }
}
