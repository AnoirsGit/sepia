// Нормализация перед сравнением текста с услышанным. Диктор говорит, а Whisper пишет по-своему: «тридцать секунд»
// у него «30 секунд», «эс-ди-кей» — «SDK», «лэнгграф» — «LandGraph», а на тишине в конце реплики он дописывает
// «Продолжение следует.». Всё это не ошибка голоса, а флаг поднимало: в lantern за ночь 13 флагов из 13 были
// такими. Поэтому обе стороны приводятся к одному виду — «как это звучит»: числа цифрами (падеж и род не важны),
// латиница по словарю озвучки или по буквам, буквы — по звучанию (безударное «о» как «а», «код» как «кот»).
// Пропавшее слово так не спрячешь: его букв в услышанном нет вовсе.
import { applyLexicon, type LexiconTerm } from './phrases.ts'

// ───────────── числа ─────────────

/** Количественные числительные во всех падежах (ё уже заменена на е). */
const CARDINAL = new Map<string, number>()
function card(value: number, ...forms: string[]) {
  for (const f of forms) CARDINAL.set(f, value)
}
card(0, 'ноль', 'нуль', 'ноля', 'нуля', 'нолю', 'нулю', 'нолем', 'нулем')
card(1, 'один', 'одна', 'одно', 'одного', 'одной', 'одному', 'одним', 'одном', 'одну')
card(2, 'два', 'две', 'двух', 'двум', 'двумя')
card(3, 'три', 'трех', 'трем', 'тремя')
card(4, 'четыре', 'четырех', 'четырем', 'четырьмя')
// «пять, пяти, пятью» — у всех на «-ь» одинаково.
const SOFT: [number, string][] = [
  [5, 'пять'], [6, 'шесть'], [7, 'семь'], [8, 'восемь'], [9, 'девять'], [10, 'десять'], [11, 'одиннадцать'],
  [12, 'двенадцать'], [13, 'тринадцать'], [14, 'четырнадцать'], [15, 'пятнадцать'], [16, 'шестнадцать'],
  [17, 'семнадцать'], [18, 'восемнадцать'], [19, 'девятнадцать'], [20, 'двадцать'], [30, 'тридцать'],
]
for (const [v, w] of SOFT) card(v, w, w.slice(0, -1) + 'и', w + 'ю')
card(8, 'восьми', 'восьмью')
card(40, 'сорок', 'сорока')
for (const [v, stem] of [[50, 'пят'], [60, 'шест'], [70, 'сем'], [80, 'восем']] as const) {
  const gen = stem === 'восем' ? 'восьми' : stem + 'и'
  card(v, stem + 'ьдесят', gen + 'десяти', stem + 'ьюдесятью', gen + 'десятью')
}
card(90, 'девяносто', 'девяноста')
card(100, 'сто', 'ста')
card(200, 'двести', 'двухсот', 'двумстам', 'двумястами', 'двухстах')
card(300, 'триста', 'трехсот', 'тремстам', 'тремястами', 'трехстах')
card(400, 'четыреста', 'четырехсот', 'четыремстам', 'четырьмястами', 'четырехстах')
for (const [v, nom, gen] of [[500, 'пятьсот', 'пят'], [600, 'шестьсот', 'шест'], [700, 'семьсот', 'сем'], [800, 'восемьсот', 'восьм'], [900, 'девятьсот', 'девят']] as const) {
  card(v, nom, gen + 'исот', gen + 'истам', gen + 'ьюстами', gen + 'истах')
}
const MULTIPLIER = new Map<string, number>()
for (const f of ['тысяча', 'тысячи', 'тысячу', 'тысячей', 'тысячью', 'тысяч', 'тысячам', 'тысячами', 'тысячах']) MULTIPLIER.set(f, 1000)
for (const f of ['миллион', 'миллиона', 'миллиону', 'миллионом', 'миллионе', 'миллионов', 'миллионам', 'миллионами', 'миллионах']) MULTIPLIER.set(f, 1e6)

/** Порядковые: основа и окончание прилагательного («сороков-ой», «двадцать трет-ьего»). */
const ORDINAL_STEMS: [string, number][] = [
  ['перв', 1], ['втор', 2], ['четверт', 4], ['пят', 5], ['шест', 6], ['седьм', 7], ['восьм', 8], ['девят', 9],
  ['десят', 10], ['одиннадцат', 11], ['двенадцат', 12], ['тринадцат', 13], ['четырнадцат', 14], ['пятнадцат', 15],
  ['шестнадцат', 16], ['семнадцат', 17], ['восемнадцат', 18], ['девятнадцат', 19], ['двадцат', 20], ['тридцат', 30],
  ['сороков', 40], ['пятидесят', 50], ['шестидесят', 60], ['семидесят', 70], ['восьмидесят', 80], ['девяност', 90],
  ['сот', 100], ['двухсот', 200], ['трехсот', 300], ['четырехсот', 400], ['пятисот', 500], ['шестисот', 600],
  ['семисот', 700], ['восьмисот', 800], ['девятисот', 900], ['тысячн', 1000], ['миллионн', 1e6],
]
const ADJ_ENDING = /^(ый|ий|ой|ая|яя|ое|ее|ого|его|ому|ему|ым|им|ом|ем|ую|юю|ые|ие|ых|их|ыми|ими)$/
const THIRD = /^трет(ий|ья|ье|ьего|ьему|ьим|ьем|ьей|ью|ьи|ьих|ьими)$/

interface Numeral {
  value: number
  ordinal: boolean
  multiplier: boolean
}

function numeral(word: string): Numeral | null {
  const c = CARDINAL.get(word)
  if (c !== undefined) return { value: c, ordinal: false, multiplier: false }
  const m = MULTIPLIER.get(word)
  if (m !== undefined) return { value: m, ordinal: false, multiplier: true }
  if (THIRD.test(word)) return { value: 3, ordinal: true, multiplier: false }
  // Длинные основы раньше коротких: «пятидесят-ый» — не «пят-идесятый».
  for (const [stem, value] of ORDINAL_STEMS.toSorted((a, b) => b[0].length - a[0].length)) {
    if (word.startsWith(stem) && ADJ_ENDING.test(word.slice(stem.length))) return { value, ordinal: true, multiplier: false }
  }
  return null
}

/** Следующее число может продолжить составное, если оно младше самого младшего разряда в нём: 300 → 80 → 5. */
function fits(value: number, last: number): boolean {
  if (last >= 1000) return value < 1000
  if (last >= 100) return value < 100
  if (last >= 20 && last % 10 === 0) return value < 10
  return false
}

/** Слова-числительные подряд → одно число цифрами: «триста восемьдесят пять» → «385», «двадцать третьего» → «23». */
function wordsToDigits(words: string[]): string[] {
  const out: string[] = []
  let big = 0 // уже набранные тысячи
  let small = 0 // набранное после последней тысячи
  let last = -1 // младший разряд последнего слова; -1 — числа сейчас нет («ноль» — тоже число)
  const flush = () => {
    if (last !== -1) out.push(String(big + small))
    big = small = 0
    last = -1
  }
  for (const word of words) {
    const n = numeral(word)
    if (!n) {
      flush()
      out.push(word)
      continue
    }
    if (n.multiplier) {
      if (last !== -1 && big === 0 && last < n.value) big = (small || 1) * n.value
      else (flush(), (big = n.value))
      small = 0
      last = n.value
    } else if (last !== -1 && fits(n.value, last)) {
      small += n.value
      last = n.value
    } else {
      flush()
      small = n.value
      last = n.value
    }
    if (n.ordinal) flush()
  }
  flush()
  return out
}

// ───────────── латиница и аббревиатуры ─────────────

const LATIN_LETTER: Record<string, string> = {
  a: 'эй', b: 'би', c: 'си', d: 'ди', e: 'и', f: 'эф', g: 'джи', h: 'эйч', i: 'ай', j: 'джей', k: 'кей', l: 'эл', m: 'эм',
  n: 'эн', o: 'оу', p: 'пи', q: 'кью', r: 'ар', s: 'эс', t: 'ти', u: 'ю', v: 'ви', w: 'дабл ю', x: 'икс', y: 'уай', z: 'зед',
}
const CYRILLIC_LETTER: Record<string, string> = {
  б: 'бэ', в: 'вэ', г: 'гэ', д: 'дэ', ж: 'жэ', з: 'зэ', к: 'ка', л: 'эл', м: 'эм', н: 'эн', п: 'пэ', р: 'эр', с: 'эс',
  т: 'тэ', ф: 'эф', х: 'ха', ц: 'цэ', ч: 'че', ш: 'ша', щ: 'ща',
}
// Общий транслит для слов, которых нет в словаре: грубый, но ему и не надо быть точным — сравнение идёт по буквам,
// и «LandGraph» → «ландграф» против сказанного «лэнгграф» — пара букв, а не пропавшее слово.
const TRANSLIT: [string, string][] = [
  ['sch', 'ш'], ['sh', 'ш'], ['ch', 'ч'], ['ph', 'ф'], ['th', 'т'], ['oo', 'у'], ['ee', 'и'], ['ck', 'к'], ['qu', 'кв'],
  ['ts', 'ц'], ['x', 'кс'], ['j', 'дж'], ['w', 'в'], ['y', 'и'], ['c', 'к'], ['a', 'а'], ['b', 'б'], ['d', 'д'],
  ['e', 'е'], ['f', 'ф'], ['g', 'г'], ['h', 'х'], ['i', 'и'], ['k', 'к'], ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'],
  ['p', 'п'], ['q', 'к'], ['r', 'р'], ['s', 'с'], ['t', 'т'], ['u', 'у'], ['v', 'в'], ['z', 'з'],
]

function transliterate(word: string): string {
  let out = ''
  let i = 0
  const w = word.toLowerCase()
  outer: while (i < w.length) {
    for (const [from, to] of TRANSLIT) {
      if (w.startsWith(from, i)) {
        out += to
        i += from.length
        continue outer
      }
    }
    out += w[i]
    i++
  }
  return out
}

/** Слово как его произносят: аббревиатура (ВСЕ ЗАГЛАВНЫЕ, до пяти букв) — по буквам, латиница — транслитом. */
function spellOut(word: string): string {
  const latin = /^[A-Za-z]+$/.test(word)
  const caps = word.length <= 5 && word === word.toUpperCase() && word !== word.toLowerCase()
  if (latin) return caps ? [...word.toLowerCase()].map((ch) => LATIN_LETTER[ch]).join(' ') : transliterate(word)
  // Кириллица заглавными — так Whisper пишет услышанное по буквам: «эс-эс-и» у него «ССЕ».
  if (caps && word.length >= 2 && word.length <= 4 && /^[А-ЯЁ]+$/.test(word)) {
    return [...word.toLowerCase()].map((ch) => CYRILLIC_LETTER[ch] ?? ch).join(' ')
  }
  return word
}

// ───────────── звучание ─────────────

const VOICED_TO_VOICELESS: Record<string, string> = { б: 'п', в: 'ф', г: 'к', д: 'т', ж: 'ш', з: 'с' }
const VOWEL: Record<string, string> = { о: 'а', я: 'а', э: 'и', е: 'и', ы: 'и', й: 'и', ю: 'у' }

/**
 * Слово → «как звучит»: безударные гласные сливаются (без ударений их не различить: Whisper пишет «Оренда» на
 * «аренду»), звонкая на конце оглушается («код» = «кот»), мягкий и твёрдый знаки и двойные буквы уходят.
 */
function sound(word: string): string {
  if (/^\d+$/.test(word)) return word
  let w = word.replace(/[ьъ]/g, '').replace(/тс/g, 'ц')
  const last = w.at(-1)
  if (last && VOICED_TO_VOICELESS[last]) w = w.slice(0, -1) + VOICED_TO_VOICELESS[last]
  w = [...w].map((ch) => VOWEL[ch] ?? ch).join('')
  return w.replace(/(.)\1+/g, '$1')
}

// ───────────── нормализация целиком ─────────────

/**
 * Текст или услышанное → слова «как звучат». Словарь озвучки — тот же, что видит голос: «SDK» в услышанном
 * и в тексте становится «эс-ди-кей», как его и прочёл диктор. Регистр словарю не важен — Whisper пишет «Sdk».
 */
export function spokenTokens(text: string, lexicon: LexiconTerm[]): string[] {
  let s = text.replace(/\{#[^}]*\}/g, ' ') // метки сцен lantern: «{#p50}» — не слова
  s = s.replace(/(?<=\p{L})-(?=\d)/gu, ' -') // Whisper пишет «kill-9», в словаре «kill -9»
  s = applyLexicon(s, lexicon, true)
  s = s.replace(/[+́]/g, '').replace(/ё/g, 'е').replace(/Ё/g, 'Е')
  s = s.replace(/(?<=\d)[  ](?=\d{3}(?!\d))/g, '') // «1 100» — одно число
  s = s.replace(/(\d)-?(?:го|му|ми|ти|ть|ой|ый|ий|ая|ое|ые|ых|ом|им|х|м|й|я|е|ю)(?![\p{L}])/gu, '$1') // «23-го» → 23
  s = s.replace(/%/g, ' процент ')
  s = s.replace(/(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/gu, ' ') // «P50», «А1» — буквы и число отдельно
  const raw = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const words = raw.flatMap((w) => spellOut(w).toLowerCase().split(' '))
  return wordsToDigits(words).map((w) => (w.startsWith('процент') ? 'процент' : w)).map(sound)
}

/**
 * Что Whisper дописывает на тишине в конце реплики — титры видео, на которых он учился. Закрытый список:
 * снимается только с хвоста услышанного и только если текст сам так не кончается.
 */
export const TAIL_HALLUCINATIONS = [
  'Продолжение следует', 'Спасибо за просмотр', 'Подписывайтесь на канал', 'Субтитры сделал DimaTorzok',
  'Субтитры создавал DimaTorzok', 'Редактор субтитров А.Синецкая Корректор А.Егорова', 'Ее', 'Угу',
]

/** Снять с хвоста услышанного известные галлюцинации, пока они там есть, а в тексте их нет. */
export function dropTailHallucinations(ref: string[], hyp: string[], lexicon: LexiconTerm[]): string[] {
  const tails = TAIL_HALLUCINATIONS.map((t) => spokenTokens(t, lexicon))
  const endsWith = (a: string[], t: string[]) => t.length <= a.length && t.every((w, i) => a[a.length - t.length + i] === w)
  let out = hyp
  for (let changed = true; changed; ) {
    changed = false
    for (const t of tails) {
      if (endsWith(out, t) && !endsWith(ref, t)) {
        out = out.slice(0, out.length - t.length)
        changed = true
      }
    }
  }
  return out
}
