// Код в кадре — чистый расчёт без React: какой кегль, где переносить строку, что делать с таблицей. Его зовут оба
// рисовальщика кода (кирпич «код» в SceneBricks.tsx и обычный код сцены в Film.tsx) и проверка `video:check`:
// одно правило — одно место, и предупреждение проверки совпадает с тем, что в кадре.
//
// Главное правило — код читается на телефоне. Поэтому сначала кегль подбирается по самой длинной строке, но не ниже
// порога читаемости; не влезло — строка переносится по смыслу (после запятой, перед оператором), а не режется
// краем кадра. Таблицу перенос ломает — её столбцы держатся пробелами, — поэтому она не переносится, а ужимается
// и, если и так не влезла, медленно едет вбок.

/** Ширина буквы моноширинного шрифта в долях кегля: у DejaVu/Liberation/Noto Mono 0,6; берём с запасом. */
export const CHAR = 0.61
/**
 * Колонка номеров строк в кирпиче «код»: цифры и ещё одна буква зазора до кода (зазор растёт с кеглем — на крупном
 * коде номер не липнет к строке), плюс постоянный отступ слева в долях `u`. Отсюда `digits: цифр + 1` в `fitCode`.
 */
export const CODE_GUTTER_PAD = 1.2
/** Высота строки кода в долях кегля. */
export const LINE = 1.45

/**
 * Порог читаемости. Обе ориентации ролика на телефоне ложатся короткой стороной на короткую сторону экрана:
 * вертикаль во весь экран, горизонталь — повёрнутым телефоном (по высоте, поля по бокам). Короткая сторона
 * телефона — около 390 pt (iPhone 12–16, большинство Android — 360–412 dp). Самый мелкий текст, который Apple
 * разрешает в интерфейсе, — 11 pt (Human Interface Guidelines, Typography: Caption 2); мельче на телефоне читать
 * уже трудно. Итого кегль в кадре ≥ 11 × (короткая сторона кадра / 390): при 1080 — около 30 px. `u` — сотая
 * короткой стороны.
 */
export const PHONE = { shortPt: 390, minPt: 11 } as const

export function readableFloor(u: number): number {
  return (u * 100 * PHONE.minPt) / PHONE.shortPt
}

/** Сколько пунктов на экране телефона займёт кегль `size` px кадра. */
export function phonePoints(size: number, u: number): number {
  return (size * PHONE.shortPt) / (u * 100)
}

/**
 * Пределы кегля в долях `u`. Нижний — порог читаемости (16:9 — как в lantern, 32 px при 1080); верхний — чтобы
 * короткий код не стал плакатом. `table` — нижний предел для таблицы: она не переносится, и ей позволено быть мельче
 * порога (проверка предупредит), но не мельче 8 pt — дальше уже не текст, а рябь.
 */
export const CODE_SIZE = {
  wide: { min: 3, max: 5 },
  tall: { min: readableFloor(1), max: 4.4 },
  table: 2.2,
} as const

/** Яркость строк кода по месту в рассказе. Проверено тестом: приглушённая читается (≥ 3:1), текущая ярче в разы. */
export const LINE_OPACITY = {
  current: 1, // строка текущего шага или подсвеченная по описанию
  seen: 0.66, // уже пройдено — читается спокойно
  ahead: 0.42, // ещё не дошли — тише, но не исчезает: зритель видит, что код продолжается
} as const

/**
 * Выровненный текст: столбцы держатся пробелами или рамкой. Признак — внутри строки (не в начале) два и больше
 * пробела подряд, и так у большинства строк блока; или рамка (│ ┃ ┌) и строки-разделители `|`. Код с одним-двумя
 * выровненными комментариями таблицей не считается: его перенос не портит.
 */
export function isAligned(lines: string[]): boolean {
  const body = lines.filter((l) => l.trim() !== '')
  if (body.length < 2) return false
  if (body.filter((l) => /[│┃┌└├╭]|^\s*\|.*\|\s*$/.test(l)).length >= 2) return true
  const gapped = body.filter((l) => /\S {2,}\S/.test(l.replace(/^\s+/, ''))).length
  return gapped >= 2 && gapped * 2 >= body.length
}

/** Строка с табуляцией — как в редакторе, четыре пробела. */
const detab = (line: string) => line.replaceAll('\t', '    ')
const indentOf = (line: string) => line.length - line.trimStart().length

const OPERATORS = [' = ', ' == ', ' != ', ' += ', ' + ', ' - ', ' * ', ' / ', ' % ', ' and ', ' or ', ' → ', ' -> ', ' => ', ' && ', ' || ', ' | ', ' if ', ' else ']

/**
 * Где резать `text`, чтобы первый кусок был не длиннее `room`. Места по убыванию смысла: перед комментарием за
 * выравнивающими пробелами; после запятой или открывающей скобки; перед оператором; на любом пробеле. Из лучшего
 * вида берём самое правое место, но не ближе 40 % колонки к началу: иначе первый кусок — огрызок. Мест нет —
 * режем по колонке (длинный UUID или путь).
 */
function breakAt(text: string, room: number, from: number): number {
  const lo = Math.max(from, Math.floor(room * 0.4))
  // Где мы внутри строкового литерала: скобка или запятая там — текст, а не синтаксис, и резать по ним хуже.
  const quoted: boolean[] = []
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    quoted.push(quote !== null)
    const c = text[i]!
    if (quote === null && (c === '"' || c === "'" || c === '`')) quote = c
    else if (quote !== null && c === quote && text[i - 1] !== '\\') quote = null
  }
  const kinds: number[][] = [[], [], [], []]
  for (let p = lo; p <= room && p < text.length; p++) {
    const before = text.slice(0, p)
    // Комментарий за выравнивающими пробелами: режем перед пробелами (код остаётся целым) или перед `#`.
    if ((/\S$/.test(before) && /^ {2,}\S/.test(text.slice(p))) || (/\S {2,}$/.test(before) && text[p] !== ' ')) kinds[0]!.push(p)
    else if (quoted[p - 1]) {
      if (text[p] === ' ' || text[p - 1] === ' ') kinds[3]!.push(p)
    } else if (/[,([{]$/.test(before) || /[,;] $/.test(before)) kinds[1]!.push(p)
    else if (OPERATORS.some((op) => text.startsWith(op, p - 1) && text[p - 1] === ' ')) kinds[2]!.push(p)
    else if (text[p] === ' ' || text[p - 1] === ' ') kinds[3]!.push(p)
  }
  for (const kind of kinds) if (kind.length) return kind.at(-1)!
  return room
}

/**
 * Одна строка кода → ряды не длиннее `cols`. Продолжение — с отступом на четыре глубже строки (как в Python и
 * TypeScript по соглашению), но не глубже трети колонки: в узкой колонке отступ съел бы место под текст.
 */
export function wrapLine(line: string, cols: number): string[] {
  const text = detab(line)
  if (text.length <= cols) return [text]
  const indent = indentOf(text)
  const cont = ' '.repeat(Math.min(indent + 4, Math.floor(cols / 3)))
  const rows: string[] = []
  let rest = text
  let room = cols
  let lead = ''
  while (rest.length > room) {
    // Первый кусок режем после своего отступа: перенос внутри ведущих пробелов не нужен.
    const cut = breakAt(rest, room, rows.length === 0 ? Math.min(indent + 1, room) : 1)
    rows.push(lead + rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
    lead = cont
    room = cols - cont.length
  }
  rows.push(lead + rest)
  return rows
}

/** Отступы вдвое: 4 → 2. Только ведущие пробелы, вложенность видна по-прежнему. */
function halveIndent(line: string): string {
  const n = indentOf(line)
  return ' '.repeat(Math.ceil(n / 2)) + line.slice(n)
}

export interface CodeRow {
  line: number // номер строки исходника, с нуля
  first: boolean // первый ряд строки: на нём номер; на остальных — значок продолжения
  text: string
}

export interface CodeFit {
  size: number // кегль, px
  rows: CodeRow[]
  /** fit — влезло без переноса; wrap — длинные строки перенесены; shrink — таблица ужата (перенос сломал бы столбцы). */
  mode: 'fit' | 'wrap' | 'shrink'
  overflowX: number // насколько таблица шире окна при этом кегле, px; 0 — влезла
  readable: boolean // кегль не ниже порога читаемости
}

export interface CodeBox {
  width: number // ширина окна кода, px, без внутренних полей
  height: number // высота под ряды, px; Infinity — не ограничена (окно прокручивается)
  u: number
  wide: boolean
  digits: number // цифр в номере строки; 0 — номеров нет
  pad: number // постоянная часть колонки номеров и отступ до кода, px
}

/**
 * Кегль и ряды кода в окне. По порядку:
 * 1. Влезает по ширине самой длинной строки не мельче нижнего предела — берём крупнейший кегль до потолка, который
 *    ещё влезает по ширине и высоте (выше предела высота не мельчит: окно прокрутится).
 * 2. Таблица — не переносим: кегль по ширине, но не мельче `CODE_SIZE.table`; что не влезло — `overflowX`.
 * 3. Иначе перенос на нижнем пределе: отступы вдвое, длинные строки — по смыслу (`wrapLine`).
 */
export function fitCode(source: string[], box: CodeBox): CodeFit {
  const { u, wide } = box
  const limits = wide ? CODE_SIZE.wide : CODE_SIZE.tall
  const min = limits.min * u
  const max = limits.max * u
  const floor = readableFloor(u)
  let lines = source.map(detab)
  const longest = (ls: string[]) => Math.max(10, ...ls.map((l) => l.length))
  const gutter = (size: number) => (box.digits > 0 ? box.digits * size * CHAR + box.pad : box.pad)
  const fitWidth = (len: number) => (box.width - box.pad) / ((len + box.digits) * CHAR)
  const plain = (size: number, mode: CodeFit['mode'], overflowX = 0): CodeFit => ({
    size,
    rows: lines.map((text, line) => ({ line, first: true, text })),
    mode,
    overflowX,
    readable: size >= floor - 1e-9,
  })

  const byWidth = fitWidth(longest(lines))
  if (byWidth >= min) {
    const byHeight = box.height / (lines.length * LINE)
    return plain(Math.max(min, Math.min(max, byWidth, byHeight)), 'fit')
  }
  if (isAligned(lines)) {
    const size = Math.min(max, Math.max(CODE_SIZE.table * u, byWidth))
    return plain(size, 'shrink', Math.max(0, longest(lines) * size * CHAR + gutter(size) - box.width))
  }
  // Узкая колонка: сначала отступы вдвое — часто этого хватает, чтобы строка влезла без переноса.
  lines = lines.map(halveIndent)
  const size = Math.max(min, Math.min(max, fitWidth(longest(lines))))
  const cols = Math.max(12, Math.floor((box.width - gutter(size)) / (size * CHAR)))
  const rows = lines.flatMap((text, line) => wrapLine(text, cols).map((piece, k) => ({ line, first: k === 0, text: piece })))
  const wrapped = rows.length > lines.length
  return { size, rows, mode: wrapped ? 'wrap' : 'fit', overflowX: 0, readable: size >= floor - 1e-9 }
}

/**
 * Сдвиг таблицы вбок на кадре `frame` из `frames`: первую треть стоит у левого края (зритель читает начало
 * строк), к 85 % плавно доезжает до правого и стоит. Движение — только от номера кадра, как во всём Film.
 */
export function panAt(frame: number, frames: number, overflowX: number): number {
  if (overflowX <= 0) return 0
  const t = Math.min(1, Math.max(0, (frame - frames * 0.33) / (frames * 0.52)))
  const eased = t * t * (3 - 2 * t)
  return overflowX * eased
}

/** Контраст по WCAG 2: цвет `fg` с непрозрачностью `opacity` на фоне `bg`. */
export function contrastRatio(fg: string, bg: string, opacity = 1): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const [f, b] = [rgb(fg), rgb(bg)]
  const mixed = f.map((c, i) => c * opacity + b[i]! * (1 - opacity))
  const lum = (cs: number[]) => {
    const [r, g, bl] = cs.map((c) => {
      const s = c / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [a, z] = [lum(mixed), lum(b)]
  return (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05)
}

/**
 * Окно обычного кода сцены в Film.tsx: поля карточки по бокам (1,8 `u`) и полоса подсветки с отступом слева
 * (0,5 + 1 `u`). Номеров строк у обычного кода нет.
 */
export const FILM_CODE = { padX: 1.8, rowPad: 1.5 } as const
/** Окно кирпича «код»: поля 2 `u` и рамка 0,2 `u` с каждой стороны. */
export const BRICK_CODE = { pad: 2, border: 0.2 } as const
/** Зазор между частями тела кадра (кадр art и код, два кирпича), в долях `u` — как `gap` тела в Film.tsx. */
export const BODY_GAP = 2

/** Окно обычного кода в колонке шириной `column`. */
export function filmCodeBox(column: number, height: number, u: number, wide: boolean): CodeBox {
  return { width: column - 2 * FILM_CODE.padX * u, height, u, wide, digits: 0, pad: FILM_CODE.rowPad * u }
}

/**
 * Где стоит обычный код в 16:9 со схемой art: рядом (полкадра) или под ней на всю ширину. Рядом — только если каждый
 * блок влезает в полкадра без переноса и ужатия: выровненную таблицу или длинную строку полкадра не вмещают, а
 * под схемой места по ширине вдвое больше. В 9:16 код всегда под схемой.
 */
export function filmCodeColumn(blocks: string[][], body: number, u: number, wide: boolean, hasArt: boolean): { width: number; stacked: boolean } {
  if (!wide) return { width: body, stacked: true }
  if (!hasArt) return { width: body, stacked: false }
  const half = (body - BODY_GAP * u) / 2
  const fits = blocks.every((lines) => fitCode(lines, filmCodeBox(half, Infinity, u, wide)).mode === 'fit')
  return fits ? { width: half, stacked: false } : { width: body, stacked: true }
}

/** Ширина окна кода в кирпиче «код», когда кирпичей в сцене `count`: в 16:9 они стоят рядом, в 9:16 — столбцом. */
export function brickCodeWidth(body: number, count: number, u: number, wide: boolean): number {
  const box = wide ? (body - (count - 1) * BODY_GAP * u) / count : body
  return box - 2 * (BRICK_CODE.pad + BRICK_CODE.border) * u
}
