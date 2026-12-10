// Разбор блока «Для видео» из урока в манифест. Без модели и без догадок: формат строгий, и любое отступление —
// ошибка с местом («сцена 2: …»), чтобы автор поправил урок, а не получил ролик с потерянным куском.
// Формат и точные выражения — те же, что у проверки блоков в атласе (check.py).
import { createHash } from 'node:crypto'
import { isBrick, parseBrick } from '../film/bricks.ts'
import { brickAnchors } from '../film/scenes.ts'
import { narrationWords, normalizeWord } from '../film/timing.ts'
import type { CodeBlock, LessonManifest, ParseVideoBlock, Reel, ReelPart, Scene, VideoHeader } from '../contract.ts'

// Строка-метка блока: по ней команда отличает «урока без блока» от «блока с ошибкой».
export const BLOCK_SUMMARY = '<summary>Для видео: текст и структура</summary>'
// Обёртка ищется по смыслу, а не байт в байт: пустые строки между её строками и пробелы в конце — дело редактора,
// а не автора (check.py атласа строже, но разбор не должен падать там, где урок просто пересохранили).
const HEAD = /<!-- private -->\s*<details>\s*$/
const TAIL = /^\s*<\/details>\s*<!-- \/private -->\s*$/

const SCENE = /^\*\*Сцена (\d+)\. (.+)\*\* · (\d+) сек · рилс: «(.+)»\s*$/
const REEL_PART = /^(\d+)(?: \(до слов «(.+)»\))?$/
const REELS_MARK = '**Нарезка на рилсы.**'
const SCENE_TABLE = ['Текст диктора', 'Иллюстрация']
const REEL_TABLE = ['Рилс', 'Сцены', 'Как назвать (варианты)', 'Подпись на экране']
// Разделитель шапки таблицы в любом виде, который пишут люди и форматтеры: `|---|`, `| --- |`, `| :--: |`.
const SEPARATOR_CELL = /^:?-{3,}:?$/
const HEADER_LABELS = { about: '**Ролик:**', audience: '**Для кого:**', titles: '**Название (варианты):**', description: '**Описание одной строкой:**' }

// Ошибка всегда начинается с места: по нему автор находит, что чинить.
function fail(place: string, message: string): never {
  throw new Error(`${place}: ${message}`)
}

const isBlank = (line: string) => line.trim() === ''

/**
 * Привязки `@слово` кирпича: каждое слово звучит в тексте диктора, и по порядку шагов — шаг появляется на своём
 * слове, а шаги идут друг за другом. Без этой проверки опечатка в слове молча превратилась бы в «шаг наугад».
 */
function checkAnchors(anchors: string[], narration: string, place: string) {
  const words = narrationWords(narration)
  let cursor = 0
  for (const anchor of anchors) {
    const want = normalizeWord(anchor)
    if (!words.includes(want)) fail(place, `слова «${anchor}» (@${anchor}) нет в тексте диктора: привязка ставится к слову, как оно написано в тексте`)
    const index = words.indexOf(want, cursor)
    if (index === -1) fail(place, `слово «${anchor}» звучит раньше слова прошлого шага: шаги появляются по порядку текста`)
    cursor = index + 1
  }
}

// Ячейки строки таблицы: `| a | b |` → ['a', 'b']. Число ячеек считается по знакам `|`, как в check.py; `\|` —
// это знак внутри ячейки (так его экранирует Markdown), он не делит ячейки и в текст идёт как `|`.
function cells(row: string, count: number, place: string): string[] {
  const line = row.trim()
  const pieces = line.split(/(?<!\\)\|/)
  if (!line.startsWith('|') || !line.endsWith('|') || pieces.length - 2 !== count) {
    fail(place, `строка таблицы должна иметь ровно ${count} ячейки, а их ${Math.max(0, pieces.length - 2)}; знак | внутри ячейки пишется как \\|: ${row.slice(0, 70)}`)
  }
  return pieces.slice(1, -1).map((cell) => cell.trim().replaceAll('\\|', '|'))
}

/** Шапка и разделитель таблицы: названия столбцов — как в формате, пробелы и выравнивание `:---` — любые. */
function isTableHead(head: string | undefined, separator: string | undefined, names: string[]): boolean {
  if (head === undefined || separator === undefined) return false
  const split = (row: string) => (row.startsWith('|') && row.endsWith('|') ? row.slice(1, -1).split('|').map((c) => c.trim()) : [])
  const columns = split(head)
  const dashes = split(separator)
  return columns.length === names.length && columns.every((c, k) => c === names[k]) && dashes.length === names.length && dashes.every((d) => SEPARATOR_CELL.test(d))
}

// Ограда блока кода по CommonMark: три и больше ``` или ~~~. Закрывает её строка из того же знака не короче
// открывающей — поэтому в блок из ```` можно положить пример с ``` внутри, и он не оборвётся на середине.
const FENCE = /^(`{3,}|~{3,})(.*)$/

// Названия через « · », каждое в «ёлочках»; в данные идут без них.
function titles(value: string, place: string): string[] {
  return value.split(' · ').map((title) => {
    const match = /^«(.+)»$/.exec(title)
    return match ? match[1] : fail(place, `название без «ёлочек»: ${title}`)
  })
}

function parseHeader(lines: string[]): VideoHeader {
  const value = (label: string) => {
    const found = lines.filter((line) => line.startsWith(label))
    if (found.length !== 1) fail('шапка', found.length === 0 ? `нет строки ${label}` : `строка ${label} встречается ${found.length} раза`)
    return found[0].slice(label.length).trim()
  }
  return {
    about: value(HEADER_LABELS.about),
    audience: value(HEADER_LABELS.audience),
    titles: titles(value(HEADER_LABELS.titles), 'шапка'),
    description: value(HEADER_LABELS.description),
  }
}

/** id урока — папка и имя файла: этого хватает, чтобы уроки разных курсов не столкнулись. Он же — папка результатов. */
export const lessonId = (path: string) => path.split('/').slice(-2).join('/').replace(/\.md$/, '')

export const parseVideoBlock: ParseVideoBlock = (markdown, options) => {
  // Переводы строк Windows и пробелы в конце строк смысла не несут: убираем до разбора, чтобы сравнения ниже
  // не зависели от редактора. Отпечаток (sha256) — от файла как он есть.
  const text = markdown.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n')
  // Блок — последний в файле: так же ищет check.py, и выше него может быть пример блока в тексте урока.
  const start = text.lastIndexOf(BLOCK_SUMMARY)
  if (start === -1) fail('блок', `нет блока «Для видео»: строки ${BLOCK_SUMMARY}`)
  if (!HEAD.test(text.slice(0, start))) fail('блок', `над ${BLOCK_SUMMARY} должны стоять <!-- private --> и <details>`)
  const end = text.slice(start).search(/<\/details>\s*<!-- \/private -->\s*$/)
  if (end === -1 || !TAIL.test(text.slice(start + end))) fail('блок', 'файл не кончается обёрткой </details> <!-- /private -->')
  const lines = text.slice(start + BLOCK_SUMMARY.length, start + end).split('\n')

  // Шапка — всё до первой сцены или до нарезки.
  let i = 0
  while (i < lines.length && !lines[i].startsWith('**Сцена') && !lines[i].startsWith(REELS_MARK)) i++
  const header = parseHeader(lines.slice(0, i))

  const scenes: Scene[] = []
  while (i < lines.length && lines[i].startsWith('**Сцена')) {
    const number = scenes.length + 1
    const place = `сцена ${number}`
    const match = SCENE.exec(lines[i])
    if (!match) fail(place, `строка сцены не по шаблону: ${lines[i].slice(0, 70)}`)
    if (Number(match[1]) !== number) fail(place, `номер сцены ${match[1]}, ожидался ${number}`)
    i++

    // Таблица: три следующие непустые строки — шапка, разделитель и одна строка с текстом.
    const table: string[] = []
    while (i < lines.length && table.length < 3) {
      if (!isBlank(lines[i])) table.push(lines[i])
      i++
    }
    if (!isTableHead(table[0], table[1], SCENE_TABLE)) fail(place, 'под сценой нет таблицы «Текст диктора | Иллюстрация»')
    if (table.length < 3) fail(place, 'в таблице сцены нет строки с текстом')
    // Вторая строка таблицы ушла бы в «прочие строки» и пропала из ролика молча: одна сцена — одна строка.
    if (lines[i]?.trim().startsWith('|')) fail(place, 'в таблице сцены больше одной строки, а нужна одна: вторую реплику — отдельной сценой')
    const [narration, illustration] = cells(table[2], 2, place)
    // Пустой текст диктора — нечего озвучивать и нечем мерить длину сцены: дальше это упало бы непонятно где.
    if (narration === '') fail(place, 'пустой текст диктора')

    // Под таблицей до следующей сцены или нарезки — блоки кода и прочие строки. Внутри кода ничего не
    // разбирается: строка «**Сцена 9…» в коде — это код, а не новая сцена.
    const code: CodeBlock[] = []
    const notes: string[] = []
    while (i < lines.length && !lines[i].startsWith('**Сцена') && !lines[i].startsWith(REELS_MARK)) {
      const line = lines[i]
      i++
      const fence = FENCE.exec(line)
      if (fence) {
        const [, mark, info] = fence
        const closing = new RegExp(`^${mark[0]}{${mark.length},}$`)
        const closes = (l: string) => closing.test(l)
        const body: string[] = []
        while (i < lines.length && !closes(lines[i])) body.push(lines[i++])
        if (i === lines.length) fail(place, `блок кода ${mark} не закрыт`)
        i++ // закрывающая ограда
        const block = { lang: info.trim() || null, text: body.join('\n') }
        // Кирпич (```кирпич терминал) проверяется здесь же: ошибка в логе или числах видна при разборе, а не в рендере.
        let brick
        try {
          brick = parseBrick(block)
        } catch (error) {
          fail(place, (error as Error).message)
        }
        if (brick) checkAnchors(brickAnchors(brick), narration, `${place}: кирпич ${brick.kind}`)
        code.push(block)
      } else if (!isBlank(line) && line !== '---') {
        notes.push(line)
      }
    }

    // Кирпич занимает тело кадра целиком; обычный код рядом с ним показать негде — пусть автор выберет.
    if (code.some(isBrick) && !code.every(isBrick)) fail(place, 'в сцене с кирпичом не должно быть обычных блоков кода')

    scenes.push({
      number,
      lineId: `scene-${String(number).padStart(2, '0')}`,
      title: match[2],
      reelTitle: match[4],
      claimedSeconds: Number(match[3]),
      narration: narration,
      illustration: illustration,
      code,
      notes,
    })
  }
  if (scenes.length === 0) fail('блок', 'нет ни одной сцены')
  if (i === lines.length) {
    // Чаще всего метка есть, но написана иначе («:» вместо точки) — тогда показать обе строки рядом.
    const near = lines.find((line) => line.startsWith('**Нарезка'))
    fail('рилсы', `нет строки ${REELS_MARK}${near ? `; есть похожая: ${near.slice(0, 40)}` : ''}`)
  }

  // Нарезка: после метки — строки таблицы. Сцена ниже нарезки потерялась бы из ролика молча, поэтому — ошибка.
  const after = lines.slice(i + 1)
  if (after.some((line) => line.startsWith('**Сцена'))) fail('рилсы', 'сцена после нарезки на рилсы')
  const rows = after.filter((line) => line.startsWith('|'))
  if (!isTableHead(rows[0], rows[1], REEL_TABLE)) fail('рилсы', `шапка таблицы рилсов не по шаблону: | ${REEL_TABLE.join(' | ')} |`)

  const reels: Reel[] = rows.slice(2).map((row, k) => {
    const number = k + 1
    const place = `рилс ${number}`
    const [numberCell, scenesCell, titlesCell, caption] = cells(row, 4, place)
    if (numberCell !== String(number)) fail(place, `номер рилса ${numberCell}, ожидался ${number}`)

    const parts = scenesCell.split(' + ').map((piece): ReelPart => {
      const match = REEL_PART.exec(piece)
      if (!match) fail(place, `кусок «${piece}» не по шаблону: «N» или «N (до слов «…»)»`)
      const scene = scenes.find((s) => s.number === Number(match[1])) ?? fail(place, `сцены ${match[1]} нет`)
      const until = match[2] ?? null
      if (until === null) return { scene: scene.number, until: null, lineId: scene.lineId, narration: scene.narration }

      // Фраза ровно одна: иначе непонятно, где резать.
      const count = scene.narration.split(until).length - 1
      if (count !== 1) fail(place, `фраза «${until}» встречается в тексте сцены ${scene.number} ${count} раз, нужно ровно один`)
      const narration = scene.narration.slice(0, scene.narration.indexOf(until)).trimEnd()
      if (narration === '') fail(place, `до фразы «${until}» в сцене ${scene.number} нет текста`)
      return { scene: scene.number, until, lineId: `${scene.lineId}-reel-${number}`, narration }
    })

    return { number, parts, titles: titles(titlesCell, place), caption: caption }
  })

  const id = lessonId(options.path)

  const manifest: LessonManifest = {
    version: 1,
    id,
    language: options.language,
    source: { path: options.path, sha256: createHash('sha256').update(markdown, 'utf8').digest('hex') },
    header,
    scenes,
    reels,
  }
  return manifest
}
