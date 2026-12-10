// Числа русскими словами — для подсказок проверки текста диктора. ESpeech цифр не читает (опыт lantern: «10:00»
// и «-2» пропадали или звучали кашей), поэтому автору нужна готовая строка, которую можно вставить в текст.
// Падеж угадать нельзя («до 15 минут» — «пятнадцати»), поэтому здесь только именительный падеж; где падеж виден
// по соседнему слову (год, «-го», «-м») — порядковое число в нужной форме.

const UNITS_M = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять']
const UNITS_F = ['ноль', 'одна', 'две', ...UNITS_M.slice(3)]
const TEENS = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать']
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто']
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот']

export type Gender = 'm' | 'f'

/** Форма слова после числа: 1 — «тысяча», 2–4 — «тысячи», 5–20 и 11–14 — «тысяч». */
export function plural(n: number, one: string, few: string, many: string): string {
  const last2 = n % 100
  const last = n % 10
  if (last2 >= 11 && last2 <= 14) return many
  if (last === 1) return one
  if (last >= 2 && last <= 4) return few
  return many
}

/** 0…999 словами. */
function triple(n: number, gender: Gender): string[] {
  const out: string[] = []
  if (n >= 100) out.push(HUNDREDS[Math.floor(n / 100)])
  const rest = n % 100
  if (rest >= 10 && rest < 20) out.push(TEENS[rest - 10])
  else {
    if (rest >= 20) out.push(TENS[Math.floor(rest / 10)])
    if (rest % 10) out.push((gender === 'f' ? UNITS_F : UNITS_M)[rest % 10])
  }
  return out
}

const SCALES: [number, Gender, string, string, string][] = [
  [1e9, 'm', 'миллиард', 'миллиарда', 'миллиардов'],
  [1e6, 'm', 'миллион', 'миллиона', 'миллионов'],
  [1e3, 'f', 'тысяча', 'тысячи', 'тысяч'],
]

/** Количественное число в именительном падеже: 4867 → «четыре тысячи восемьсот шестьдесят семь». */
export function cardinal(n: number, gender: Gender = 'm'): string {
  if (!Number.isInteger(n) || n < 0) throw new Error(`cardinal: нужно целое ≥ 0, а не ${n}`)
  if (n === 0) return 'ноль'
  const out: string[] = []
  let rest = n
  for (const [size, g, one, few, many] of SCALES) {
    const count = Math.floor(rest / size)
    if (count) out.push(...triple(count, g), plural(count, one, few, many))
    rest %= size
  }
  out.push(...triple(rest, gender))
  return out.join(' ')
}

const FRACTION = ['', 'десят', 'сот', 'тысячн', 'десятитысячн']

/**
 * Дробь «8,8» → «восемь целых восемь десятых». Именно «целых»: «восемь и восемь десятых» в lantern звучало
 * неправильно, владелец просил «целых» (или перефразировать). Дробная часть — женский род («две десятых»).
 */
export function decimalWords(whole: string, fraction: string): string {
  const w = Number(whole)
  const f = Number(fraction)
  const stem = FRACTION[fraction.length] ?? FRACTION[4]
  const wholePart = `${cardinal(w, 'f')} ${plural(w, 'целая', 'целых', 'целых')}`
  const fractionPart = `${cardinal(f, 'f')} ${stem}${plural(f, 'ая', 'ых', 'ых')}`
  return `${wholePart} ${fractionPart}`
}

/** «процент / процента / процентов» после числа; после дроби — всегда «процента». */
export function percentWord(number: string): string {
  if (/[.,]/.test(number)) return 'процента'
  return plural(Number(number.replace(/\s/g, '')), 'процент', 'процента', 'процентов')
}

export type YearCase = 'nom' | 'gen' | 'prep'

// Порядковые: основа и окончания трёх падежей. «Третий» склоняется иначе — у него своя строка.
const ORD_UNITS = ['', 'перв', 'втор', 'трет', 'четвёрт', 'пят', 'шест', 'седьм', 'восьм', 'девят']
const ORD_TEENS = ['десят', 'одиннадцат', 'двенадцат', 'тринадцат', 'четырнадцат', 'пятнадцат', 'шестнадцат', 'семнадцат', 'восемнадцат', 'девятнадцат']
const ORD_TENS = ['', '', 'двадцат', 'тридцат', 'сороков', 'пятидесят', 'шестидесят', 'семидесят', 'восьмидесят', 'девяност']
const ORD_HUNDREDS = ['', 'сот', 'двухсот', 'трёхсот', 'четырёхсот', 'пятисот', 'шестисот', 'семисот', 'восьмисот', 'девятисот']
const ORD_THOUSANDS = ['', 'тысячн', 'двухтысячн', 'трёхтысячн']

function ending(stem: string, kase: YearCase): string {
  if (stem === 'трет') return { nom: 'третий', gen: 'третьего', prep: 'третьем' }[kase]
  // «второй», «шестой», «седьмой», «восьмой», «сороковой» — ударное окончание «-ой»; остальные — «-ый».
  const stressed = ['втор', 'шест', 'седьм', 'восьм', 'сороков'].includes(stem)
  return stem + { nom: stressed ? 'ой' : 'ый', gen: 'ого', prep: 'ом' }[kase]
}

/** Год порядковым числом: 2026 и «году» → «две тысячи двадцать шестом». Годы 1000–3999. */
export function yearOrdinal(year: number, kase: YearCase): string {
  if (!Number.isInteger(year) || year < 1000 || year > 3999) throw new Error(`yearOrdinal: год 1000–3999, а не ${year}`)
  const thousands = Math.floor(year / 1000)
  const rest = year % 1000
  if (rest === 0) return ending(ORD_THOUSANDS[thousands], kase)
  const head = thousands === 1 ? ['тысяча'] : cardinal(thousands * 1000).split(' ')
  const hundreds = Math.floor(rest / 100)
  const tail = rest % 100
  if (tail === 0) return [...head, ending(ORD_HUNDREDS[hundreds], kase)].join(' ')
  const words = [...head]
  if (hundreds) words.push(HUNDREDS[hundreds])
  if (tail < 10) words.push(ending(ORD_UNITS[tail], kase))
  else if (tail < 20) words.push(ending(ORD_TEENS[tail - 10], kase))
  else if (tail % 10 === 0) words.push(ending(ORD_TENS[tail / 10], kase))
  else words.push(TENS[Math.floor(tail / 10)], ending(ORD_UNITS[tail % 10], kase))
  return words.join(' ')
}
