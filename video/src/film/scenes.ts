// Разбор кирпичей-сцен из шаблонов lantern: схема, сравнение, шаги, итог, вопрос, код. Содержимое — простые строки
// внутри блока ```кирпич <вид>, по одной вещи на строку; любое отступление — ошибка с номером строки и примером,
// как надо. Чистый расчёт без React и без `node:`. Рисует src/remotion/SceneBricks.tsx, формат — docs/video-bricks.md.
import type { Brick, BrickItem, CodeBlock, CodeBrick, CodeStep, CompareBrick, DiagramBrick, DiagramNode, QuizBrick, StepsBrick, SummaryBrick } from '../contract.ts'

// Пределы — из правил lantern (docs/script-format.md) и правила владельца «по одному элементу, крупно»: больше
// пунктов в кадре телефона уже не прочесть за время голоса.
export const LIMITS = { steps: 6, summary: 4, compareSide: 5, quizOptions: 4, codeLines: 40, diagramNodes: 8 }

type Fail = (message: string, line?: number) => never

/** Ошибка кирпича с видом и, если есть, номером строки содержимого. */
function failer(kind: string): Fail {
  return (message: string, line?: number): never => {
    throw new Error(`кирпич ${kind}: ${line === undefined ? '' : `строка ${line}: `}${message}`)
  }
}

/** Непустые строки содержимого с номерами (с единицы, как видит автор в блоке). */
function rows(text: string): { n: number; text: string }[] {
  return text
    .split('\n')
    .map((raw, i) => ({ n: i + 1, text: raw.trim() }))
    .filter((row) => row.text !== '')
}

// `@слово` в конце строки: перед ним пробел, само слово — без пробелов. `почта user@mail` — не привязка.
const ANCHOR = /\s+@(\S+)$/

/** Текст строки и слово привязки. `@` без слова — ошибка: автор хотел привязку, но не дописал. */
export function splitAnchor(text: string, fail: Fail, line: number): BrickItem {
  if (/(^|\s)@$/.test(text)) fail('после @ нет слова: «… @очередь»', line)
  const match = ANCHOR.exec(text)
  if (match === null) return { text, word: null }
  const rest = text.slice(0, match.index).trim()
  return { text: rest, word: match[1] }
}

/** Слова привязки кирпича: разбор урока сверяет их с текстом диктора. */
export function brickAnchors(brick: Brick): string[] {
  const words: (string | null)[] = []
  if (brick.kind === 'схема') words.push(...brick.steps.map((s) => s.word))
  else if (brick.kind === 'сравнение') words.push(...[...brick.left.items, ...brick.right.items].map((i) => i.word))
  else if (brick.kind === 'шаги' || brick.kind === 'итог') words.push(...brick.items.map((i) => i.word))
  else if (brick.kind === 'вопрос') words.push(...brick.options.map((i) => i.word))
  else if (brick.kind === 'код') words.push(...brick.steps.map((s) => s.word))
  return words.filter((w): w is string => w !== null)
}

/** Сколько секунд кирпич просит сверх голоса: у вопроса — пауза на ответ и время показать ответ. */
export const ANSWER_SHOW_SECONDS = 1.5
export function brickHoldSeconds(bricks: Brick[]): number {
  return Math.max(0, ...bricks.map((b) => (b.kind === 'вопрос' ? b.pause + ANSWER_SHOW_SECONDS : 0)))
}

// ───────────────────────────── список: шаги и итог ─────────────────────────────

// «1. текст», «1) текст», «- текст», «• текст» — номер и маркер отбрасываются: номер кирпич ставит сам.
const LIST_MARK = /^(?:\d+[.)]|[-•*])\s+/

function parseList(kind: 'шаги' | 'итог', text: string, max: number): BrickItem[] {
  const fail: Fail = failer(kind)
  const items = rows(text).map((row) => {
    const item = splitAnchor(row.text.replace(LIST_MARK, ''), fail, row.n)
    if (item.text === '') fail('пустой пункт', row.n)
    return item
  })
  if (items.length === 0) fail('нет ни одного пункта: по пункту на строку')
  if (items.length > max) fail(`пунктов ${items.length}, а больше ${max} в кадре не прочесть — разбейте на две сцены`)
  return items
}

const parseSteps = (block: CodeBlock): StepsBrick => ({ kind: 'шаги', items: parseList('шаги', block.text, LIMITS.steps) })

function parseSummary(block: CodeBlock): SummaryBrick {
  const title = block.lang!.split(/\s+/).slice(2).join(' ')
  return { kind: 'итог', title: title === '' ? null : title, items: parseList('итог', block.text, LIMITS.summary) }
}

// ───────────────────────────── сравнение ─────────────────────────────

const VERDICT_WORDS = ['плохо-хорошо', 'плохо/хорошо']

function parseCompare(block: CodeBlock): CompareBrick {
  const fail: Fail = failer('сравнение')
  const variant = block.lang!.split(/\s+/).slice(2).join(' ')
  if (variant !== '' && !VERDICT_WORDS.includes(variant)) {
    fail(`вариант «${variant}» не знаю: без слова — два равных варианта, «плохо-хорошо» — слева ✕, справа ✓`)
  }
  const sides: Record<'слева' | 'справа', { title: string; items: BrickItem[] } | null> = { слева: null, справа: null }
  let current: 'слева' | 'справа' | null = null
  for (const row of rows(block.text)) {
    const head = /^(слева|справа):\s*(.*)$/.exec(row.text)
    if (head) {
      const side = head[1] as 'слева' | 'справа'
      if (sides[side] !== null) fail(`второй раз «${side}:»`, row.n)
      if (head[2] === '') fail(`у столбца «${side}» нет заголовка: «${side}: Без аренды»`, row.n)
      sides[side] = { title: head[2], items: [] }
      current = side
    } else if (/^[-•*]\s+/.test(row.text)) {
      if (current === null) fail('пункт до «слева:» — сначала заголовок столбца', row.n)
      const item = splitAnchor(row.text.replace(/^[-•*]\s+/, ''), fail, row.n)
      if (item.text === '') fail('пустой пункт', row.n)
      sides[current]!.items.push(item)
    } else fail(`строка не по шаблону «слева: заголовок», «справа: заголовок» или «- пункт»: ${row.text}`, row.n)
  }
  const left = sides['слева'] ?? fail('нет столбца «слева: заголовок»')
  const right = sides['справа'] ?? fail('нет столбца «справа: заголовок»')
  for (const [name, side] of [['слева', left], ['справа', right]] as const) {
    if (side.items.length === 0) fail(`в столбце «${name}» нет пунктов: «- пункт» под заголовком`)
    if (side.items.length > LIMITS.compareSide) fail(`в столбце «${name}» ${side.items.length} пунктов, больше ${LIMITS.compareSide} не влезет крупно`)
  }
  return { kind: 'сравнение', verdict: variant !== '', left, right }
}

// ───────────────────────────── вопрос ─────────────────────────────

function parseQuiz(block: CodeBlock): QuizBrick {
  const fail: Fail = failer('вопрос')
  let question: string | null = null
  const options: BrickItem[] = []
  let answer = -1
  let pause = 3
  for (const row of rows(block.text)) {
    const option = /^([-+])\s+(.*)$/.exec(row.text)
    const hold = /^пауза:\s*(.*)$/.exec(row.text)
    if (option) {
      const item = splitAnchor(option[2], fail, row.n)
      if (item.text === '') fail('пустой вариант', row.n)
      if (option[1] === '+') {
        if (answer !== -1) fail('второй верный вариант «+»: верный — ровно один', row.n)
        answer = options.length
      }
      options.push(item)
    } else if (hold) {
      const seconds = Number(hold[1].replace(',', '.'))
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 10) fail(`пауза «${hold[1]}»: нужно число секунд от 1 до 10`, row.n)
      pause = seconds
    } else if (question === null && options.length === 0) question = row.text
    else fail(`строка не по шаблону: вопрос — первой строкой, варианты — «- неверный» и «+ верный», «пауза: 3»: ${row.text}`, row.n)
  }
  if (question === null) fail('нет вопроса: первая строка — сам вопрос')
  if (options.length < 2) fail('вариантов меньше двух: «- неверный», «+ верный»')
  if (options.length > LIMITS.quizOptions) fail(`вариантов ${options.length}, больше ${LIMITS.quizOptions} не прочесть за паузу`)
  if (answer === -1) fail('нет верного варианта: отметьте его «+ » вместо «- »')
  return { kind: 'вопрос', question, options, answer, pause }
}

// ───────────────────────────── код ─────────────────────────────

// Шаги — строки `шаг: 3 подпись @слово` или `шаг: 3-5 …` в самом конце блока, после кода.
const CODE_STEP = /^шаг:\s*(\d+)(?:\s*-\s*(\d+))?(?:\s+(.*))?$/

function parseCode(block: CodeBlock): CodeBrick {
  const fail: Fail = failer('код')
  const lang = block.lang!.split(/\s+/).slice(2).join(' ')
  const all = block.text.split('\n')
  // Шаги отрезаются с конца: строка `шаг:` посреди кода — это код (например, текст в строке Python).
  let end = all.length
  while (end > 0 && (all[end - 1].trim() === '' || all[end - 1].trimStart().startsWith('шаг:'))) end--
  const lines = all.slice(0, end)
  if (lines.length === 0) fail('нет кода: сначала код, под ним строки «шаг: 2 подпись»')
  if (lines.length > LIMITS.codeLines) fail(`строк кода ${lines.length}, больше ${LIMITS.codeLines} крупно не показать — сократите строкой «...»`)
  const steps: CodeStep[] = []
  all.slice(end).forEach((raw, k) => {
    const n = end + k + 1
    if (raw.trim() === '') return
    const match = CODE_STEP.exec(raw.trim())
    if (match === null) fail(`шаг не по шаблону «шаг: 3 подпись» или «шаг: 3-5 подпись»: ${raw.trim()}`, n)
    const from = Number(match[1])
    const to = match[2] === undefined ? from : Number(match[2])
    if (from < 1 || to > lines.length || to < from) fail(`строки ${from}–${to}: в коде строки с 1 по ${lines.length}`, n)
    const rest = splitAnchor(match[3] ?? '', fail, n)
    // splitAnchor ждёт пробел перед @: `шаг: 3 @слово` без подписи даёт текст «@слово» — разбираем сами.
    const bare = /^@(\S+)$/.exec(rest.text)
    steps.push({ from, to, note: bare ? null : rest.text === '' ? null : rest.text, word: bare ? bare[1] : rest.word })
  })
  return { kind: 'код', lang: lang === '' ? null : lang, lines, steps }
}

// ───────────────────────────── схема ─────────────────────────────

// `узел: id "подпись" x y` — координаты можно опустить у всех узлов сразу: тогда узлы встают в ряд по порядку.
const NODE = /^узел:\s*([\p{L}\p{N}_-]+)\s+(?:"([^"]*)"|«([^»]*)»)(?:\s+(-?\d+(?:[.,]\d+)?)\s+(-?\d+(?:[.,]\d+)?))?$/u
const EDGE = /^стрелка:\s*([\p{L}\p{N}_-]+)\s*->\s*([\p{L}\p{N}_-]+)(?:\s+(?:"([^"]*)"|«([^»]*)»))?$/u
const STEP = /^шаг:\s*(.+)$/
const LOOP = /^цикл:\s*(.+)$/
const num = (s: string) => Number(s.replace(',', '.'))

function parseDiagram(block: CodeBlock): DiagramBrick {
  const fail: Fail = failer('схема')
  const nodes: (DiagramNode & { placed: boolean })[] = []
  const edges: DiagramBrick['edges'] = []
  const steps: DiagramBrick['steps'] = []
  let loop: string[] = []
  const known = (id: string, line: number) => {
    if (!nodes.some((node) => node.id === id)) fail(`узла «${id}» нет: сначала «узел: ${id} "подпись"»`, line)
  }
  for (const row of rows(block.text)) {
    const node = NODE.exec(row.text)
    const edge = EDGE.exec(row.text)
    const step = STEP.exec(row.text)
    const cycle = LOOP.exec(row.text)
    if (node) {
      const id = node[1]
      if (nodes.some((n) => n.id === id)) fail(`узел «${id}» объявлен второй раз`, row.n)
      const label = (node[2] ?? node[3]).trim()
      if (label === '') fail(`у узла «${id}» пустая подпись`, row.n)
      const placed = node[4] !== undefined
      nodes.push({ id, label, x: placed ? num(node[4]) : nodes.length, y: placed ? num(node[5]) : 0, placed })
    } else if (edge) {
      known(edge[1], row.n)
      known(edge[2], row.n)
      if (edge[1] === edge[2]) fail('стрелка из узла в него же — для повтора есть «цикл:»', row.n)
      const label = edge[3] ?? edge[4] ?? null
      edges.push({ from: edge[1], to: edge[2], label: label === null || label.trim() === '' ? null : label.trim() })
    } else if (step) {
      const item = splitAnchor(step[1], fail, row.n)
      const ids = item.text.split(/\s+/).filter(Boolean)
      if (ids.length === 0) fail('в шаге нет узлов: «шаг: a b @слово»', row.n)
      ids.forEach((id) => known(id, row.n))
      steps.push({ nodes: ids, word: item.word })
    } else if (cycle) {
      if (loop.length > 0) fail('второй «цикл:» — подсветка бежит по одному циклу', row.n)
      loop = cycle[1].split(/\s+/).filter(Boolean)
      loop.forEach((id) => known(id, row.n))
      if (loop.length < 2) fail('в цикле нужно хотя бы два узла', row.n)
    } else {
      fail(`строка не по шаблону: «узел: id "подпись" x y», «стрелка: a -> b "подпись"», «шаг: a b @слово», «цикл: a b c»: ${row.text}`, row.n)
    }
  }
  if (nodes.length === 0) fail('нет ни одного узла: «узел: id "подпись" x y»')
  if (nodes.length > LIMITS.diagramNodes) fail(`узлов ${nodes.length}, больше ${LIMITS.diagramNodes} на телефоне не прочесть`)
  // Координаты — у всех или ни у кого: смесь «ряд по порядку» и «по координатам» поставила бы узлы друг на друга.
  if (nodes.some((n) => n.placed) && !nodes.every((n) => n.placed)) {
    fail(`координаты есть не у всех узлов: нет у ${nodes.filter((n) => !n.placed).map((n) => `«${n.id}»`).join(', ')}`)
  }
  for (let a = 0; a < nodes.length; a++) {
    for (let b = a + 1; b < nodes.length; b++) {
      if (nodes[a].x === nodes[b].x && nodes[a].y === nodes[b].y) fail(`узлы «${nodes[a].id}» и «${nodes[b].id}» в одной точке ${nodes[a].x} ${nodes[a].y}`)
    }
  }
  // Узел, которого нет ни в одном шаге, так и не появился бы — молча потерянный кусок схемы.
  if (steps.length > 0) {
    const shown = new Set(steps.flatMap((s) => s.nodes))
    const lost = nodes.filter((n) => !shown.has(n.id))
    if (lost.length > 0) fail(`узел ${lost.map((n) => `«${n.id}»`).join(', ')} не появится: добавьте его в какой-нибудь «шаг:»`)
  }
  return {
    kind: 'схема',
    nodes: nodes.map(({ id, label, x, y }) => ({ id, label, x, y })),
    edges,
    steps: steps.length > 0 ? steps : nodes.map((n) => ({ nodes: [n.id], word: null })),
    loop,
  }
}

/** Разбор кирпичей этого файла по виду; чужой вид — null (его разбирает bricks.ts). */
export function parseSceneBrick(kind: string, block: CodeBlock): Brick | null {
  if (kind === 'схема') return parseDiagram(block)
  if (kind === 'сравнение') return parseCompare(block)
  if (kind === 'шаги') return parseSteps(block)
  if (kind === 'итог') return parseSummary(block)
  if (kind === 'вопрос') return parseQuiz(block)
  if (kind === 'код') return parseCode(block)
  return null
}

export const SCENE_KINDS = ['схема', 'сравнение', 'шаги', 'итог', 'вопрос', 'код'] as const
