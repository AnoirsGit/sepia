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
const HEAD = `<!-- private -->\n\n<details>\n${BLOCK_SUMMARY}\n\n`
const TAIL = '\n\n</details>\n\n<!-- /private -->\n'

const SCENE = /^\*\*Сцена (\d+)\. (.+)\*\* · (\d+) сек · рилс: «(.+)»\s*$/
const REEL_PART = /^(\d+)(?: \(до слов «(.+)»\))?$/
const REELS_MARK = '**Нарезка на рилсы.**'
const SCENE_TABLE = ['| Текст диктора | Иллюстрация |', '|---|---|']
const REEL_TABLE = ['| Рилс | Сцены | Как назвать (варианты) | Подпись на экране |', '|---|---|---|---|']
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

// Ячейки строки таблицы: `| a | b |` → ['a', 'b']. Число ячеек считается по знакам `|`, как в check.py.
function cells(row: string, count: number, place: string): string[] {
  const line = row.trim()
  if (!line.startsWith('|') || !line.endsWith('|') || line.split('|').length - 1 !== count + 1) {
    fail(place, `строка таблицы должна иметь ровно ${count} ячейки: ${row.slice(0, 70)}`)
  }
  return line.slice(1, -1).split('|').map((cell) => cell.trim())
}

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
  // Блок — последний в файле: так же ищет check.py, и выше него может быть пример блока в тексте урока.
  const start = markdown.lastIndexOf(HEAD)
  if (start === -1) fail('блок', 'нет блока «Для видео» в обёртке <!-- private --> <details> <summary>')
  if (!markdown.endsWith(TAIL)) fail('блок', 'файл не кончается обёрткой </details> <!-- /private -->')
  const lines = markdown.slice(start + HEAD.length, markdown.length - TAIL.length).split('\n')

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
    if (table[0] !== SCENE_TABLE[0] || table[1] !== SCENE_TABLE[1]) fail(place, 'под сценой нет таблицы «Текст диктора | Иллюстрация»')
    if (table.length < 3) fail(place, 'в таблице сцены нет строки с текстом')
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
      if (line.startsWith('```')) {
        const body: string[] = []
        while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++])
        if (i === lines.length) fail(place, 'блок кода ``` не закрыт')
        i++ // закрывающая ```
        const block = { lang: line.slice(3).trim() || null, text: body.join('\n') }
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
  if (i === lines.length) fail('рилсы', `нет строки ${REELS_MARK}`)

  // Нарезка: после метки — строки таблицы. Сцена ниже нарезки потерялась бы из ролика молча, поэтому — ошибка.
  const after = lines.slice(i + 1)
  if (after.some((line) => line.startsWith('**Сцена'))) fail('рилсы', 'сцена после нарезки на рилсы')
  const rows = after.filter((line) => line.startsWith('|'))
  if (rows[0] !== REEL_TABLE[0] || rows[1] !== REEL_TABLE[1]) fail('рилсы', 'шапка таблицы рилсов не по шаблону')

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
