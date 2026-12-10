// Кирпичи-сцены (схема, сравнение, шаги, итог, вопрос, код): разбор содержимого, понятные ошибки, кадры шагов по
// голосу и по `@слову`, пауза вопроса в длине сцены, геометрия схемы. Браузер не нужен.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { CodeBrick, CompareBrick, DiagramBrick, QuizBrick, StepsBrick, SummaryBrick, VoiceTrack } from '../src/contract.ts'
import { parseBrick, sceneBricks } from '../src/film/bricks.ts'
import { diagramBounds, edgeRoute, layoutDiagram } from '../src/film/diagram.ts'
import { planFilm } from '../src/film/plan.ts'
import { brickHoldSeconds } from '../src/film/scenes.ts'
import { countLines, defaultWindow, fitText, normalizeWord, spokenWords, stepFrames } from '../src/film/timing.ts'
import { parseVideoBlock } from '../src/parse/block.ts'

const brick = (lang: string, text: string) => parseBrick({ lang: `кирпич ${lang}`, text })
const lessonUrl = new URL('./fixtures/scenes-lesson.md', import.meta.url)
const parseLesson = (markdown: string) => parseVideoBlock(markdown, { path: 'fixtures/scenes-lesson.md', language: 'ru' })

// ───────────────────────────── разбор ─────────────────────────────

test('схема: узлы, стрелки с подписью и без, шаги с @словом, цикл', () => {
  const d = brick('схема', ['узел: a "Очередь" 0 0', 'узел: b «Воркер» 1 0', 'стрелка: a -> b "берёт"', 'стрелка: b -> a', 'шаг: a @очередь', 'шаг: b', 'цикл: a b'].join('\n')) as DiagramBrick
  assert.deepEqual(d.nodes, [
    { id: 'a', label: 'Очередь', x: 0, y: 0 },
    { id: 'b', label: 'Воркер', x: 1, y: 0 },
  ])
  assert.deepEqual(d.edges, [
    { from: 'a', to: 'b', label: 'берёт' },
    { from: 'b', to: 'a', label: null },
  ])
  assert.deepEqual(d.steps, [
    { nodes: ['a'], word: 'очередь' },
    { nodes: ['b'], word: null },
  ])
  assert.deepEqual(d.loop, ['a', 'b'])
})

test('схема: без координат — ряд по порядку, без шагов — узел за узлом', () => {
  const d = brick('схема', 'узел: a "A"\nузел: b "B"\nузел: c "C"\nстрелка: a -> b\nстрелка: b -> c') as DiagramBrick
  assert.deepEqual(d.nodes.map((n) => [n.x, n.y]), [[0, 0], [1, 0], [2, 0]])
  assert.deepEqual(d.steps.map((s) => s.nodes), [['a'], ['b'], ['c']])
})

test('схема: ошибки называют строку и как надо', () => {
  const bad = (text: string) => () => brick('схема', text)
  assert.throws(bad('узел: a "A"\nстрелка: a -> z'), /кирпич схема: строка 2: узла «z» нет: сначала «узел: z "подпись"»/)
  assert.throws(bad('узел: a "A" 0 0\nузел: b "B"'), /координаты есть не у всех узлов: нет у «b»/)
  assert.throws(bad('узел: a "A"\nузел: b "B"\nшаг: a'), /узел «b» не появится: добавьте его в какой-нибудь «шаг:»/)
  assert.throws(bad('узел: a "A"\nузел: a "B"'), /строка 2: узел «a» объявлен второй раз/)
  assert.throws(bad('узел: a "A" 0 0\nузел: b "B" 0 0'), /в одной точке/)
  assert.throws(bad('узел: a "A"\nцикл: a'), /в цикле нужно хотя бы два узла/)
  assert.throws(bad('узел a "A"'), /строка 1: строка не по шаблону: «узел: id "подпись" x y»/)
  assert.throws(bad('узел: a "A"\nшаг: a @'), /после @ нет слова/)
  assert.throws(bad(''), /нет ни одного узла/)
})

test('сравнение: нейтральное и «плохо-хорошо», пункты с привязкой', () => {
  const text = 'слева: В памяти\n- быстро @быстро\n- стирается\nсправа: В базе\n- надёжно'
  const neutral = brick('сравнение', text) as CompareBrick
  assert.equal(neutral.verdict, false)
  assert.deepEqual(neutral.left, { title: 'В памяти', items: [{ text: 'быстро', word: 'быстро' }, { text: 'стирается', word: null }] })
  assert.equal((brick('сравнение плохо-хорошо', text) as CompareBrick).verdict, true)
  assert.throws(() => brick('сравнение хорошо-плохо', text), /вариант «хорошо-плохо» не знаю/)
  assert.throws(() => brick('сравнение', '- пункт\nсправа: B\n- x'), /строка 1: пункт до «слева:»/)
  assert.throws(() => brick('сравнение', 'слева: A\n- x'), /нет столбца «справа: заголовок»/)
  assert.throws(() => brick('сравнение', 'слева: A\nсправа: B\n- x'), /в столбце «слева» нет пунктов/)
  assert.throws(() => brick('сравнение', `слева: A\n${'- x\n'.repeat(6)}справа: B\n- y`), /в столбце «слева» 6 пунктов, больше 5/)
})

test('шаги и итог: номер и маркер отброшены, заголовок итога из строки языка, предел пунктов', () => {
  const steps = brick('шаги', '1. взять @берёт\n2) отправить\n- записать') as StepsBrick
  assert.deepEqual(steps.items, [
    { text: 'взять', word: 'берёт' },
    { text: 'отправить', word: null },
    { text: 'записать', word: null },
  ])
  assert.equal((brick('итог', 'a\nb') as SummaryBrick).title, null)
  assert.equal((brick('итог Главное за минуту', 'a') as SummaryBrick).title, 'Главное за минуту')
  assert.throws(() => brick('шаги', 'a\nb\nc\nd\ne\nf\ng'), /пунктов 7, а больше 6 в кадре не прочесть/)
  assert.throws(() => brick('итог', '\n\n'), /нет ни одного пункта/)
})

test('вопрос: вопрос, варианты, верный, пауза; ошибки', () => {
  const q = brick('вопрос', 'Что увидит воркер?\n- пусто\n+ задачу\n- ошибку\nпауза: 4,5') as QuizBrick
  assert.equal(q.question, 'Что увидит воркер?')
  assert.deepEqual(q.options.map((o) => o.text), ['пусто', 'задачу', 'ошибку'])
  assert.equal(q.answer, 1)
  assert.equal(q.pause, 4.5)
  assert.equal((brick('вопрос', 'Q?\n- a\n+ b') as QuizBrick).pause, 3)
  assert.throws(() => brick('вопрос', 'Q?\n- a\n- b'), /нет верного варианта/)
  assert.throws(() => brick('вопрос', 'Q?\n+ a\n+ b'), /строка 3: второй верный вариант/)
  assert.throws(() => brick('вопрос', 'Q?\n+ a'), /вариантов меньше двух/)
  assert.throws(() => brick('вопрос', 'Q?\n+ a\n- b\nпауза: 30'), /пауза «30»: нужно число секунд от 1 до 10/)
  assert.throws(() => brick('вопрос', '- a\n+ b'), /нет вопроса/)
})

test('код: строки до шагов, шаги с диапазоном, подписью и словом; `шаг:` посреди кода — код', () => {
  const c = brick('код python', 'x = 1\ntext = "шаг: 1"\ny = 2\n\nшаг: 1 первая @берёт\nшаг: 2-3\nшаг: 3 @снимает') as CodeBrick
  assert.equal(c.lang, 'python')
  assert.deepEqual(c.lines, ['x = 1', 'text = "шаг: 1"', 'y = 2'])
  assert.deepEqual(c.steps, [
    { from: 1, to: 1, note: 'первая', word: 'берёт' },
    { from: 2, to: 3, note: null, word: null },
    { from: 3, to: 3, note: null, word: 'снимает' },
  ])
  assert.equal((brick('код', 'a') as CodeBrick).lang, null)
  assert.throws(() => brick('код', 'a\nb\nшаг: 3'), /строка 3: строки 3–3: в коде строки с 1 по 2/)
  assert.throws(() => brick('код', 'a\nшаг: два'), /шаг не по шаблону/)
  assert.throws(() => brick('код', 'шаг: 1'), /нет кода/)
})

test('неизвестный кирпич перечисляет все виды', () => {
  assert.throws(() => brick('график', '1'), /есть «терминал», «счётчик», «схема», «сравнение», «шаги», «итог», «вопрос», «код»/)
})

// ───────────────────────────── урок целиком ─────────────────────────────

test('урок-образец: все шесть видов разбираются, привязки сверены с текстом', async () => {
  const manifest = parseLesson(await readFile(lessonUrl, 'utf8'))
  const kinds = manifest.scenes.flatMap((s) => sceneBricks(s.code).map((b) => b.kind))
  assert.deepEqual(kinds, ['схема', 'сравнение', 'сравнение', 'шаги', 'код', 'итог', 'вопрос', 'схема'])
})

test('урок: слово привязки, которого нет в тексте или которое идёт не по порядку, — ошибка с местом', async () => {
  const text = await readFile(lessonUrl, 'utf8')
  assert.throws(() => parseLesson(text.replace('шаг: gpu @карта', 'шаг: gpu @видеокарта')), /^Error: сцена 1: кирпич схема: слова «видеокарта» \(@видеокарта\) нет в тексте диктора/)
  // «пишет» звучит в сцене 4 последним: поставленное первым, оно оставило бы остальным шагам пустой хвост.
  assert.throws(() => parseLesson(text.replace('1. взять задачу и аренду @берёт', '1. взять задачу и аренду @пишет')), /^Error: сцена 4: кирпич шаги: слово «отправляет» звучит раньше слова прошлого шага/)
})

// ───────────────────────────── время шагов ─────────────────────────────

test('слова: без регистра, знаков, ударений; ё = е', () => {
  assert.equal(normalizeWord('Очередь,'), 'очередь')
  assert.equal(normalizeWord('«з+амок»'), 'замок')
  assert.equal(normalizeWord('берёт'), normalizeWord('берет'))
})

test('звучащие слова из субтитров: есть метки у всех показов — список, нет хоть у одного — пусто', () => {
  const cues = [
    { text: 'Задача в очереди.', from: 0, to: 30, words: [0, 10, 20] },
    { text: 'Воркер берёт', from: 30, to: 60, words: [30, 45] },
  ]
  assert.deepEqual(spokenWords(cues).map((w) => `${w.word}@${w.frame}`), ['задача@0', 'в@10', 'очереди@20', 'воркер@30', 'берет@45'])
  assert.deepEqual(spokenWords([cues[0], { text: 'Воркер берёт', from: 30, to: 60 }]), [])
})

test('шаги без привязки — поровну в окне; окно по умолчанию — от полсекунды до 75 % голоса', () => {
  const window = defaultWindow(300, 30)
  assert.deepEqual(window, { from: 15, to: 225 })
  assert.deepEqual(stepFrames([null, null, null], window, []), [15, 120, 225])
  assert.deepEqual(stepFrames([null], window, []), [15])
  // Есть `@слово`, но меток нет (озвучка тишиной) — тоже поровну.
  assert.deepEqual(stepFrames(['очереди', null, null], window, []), [15, 120, 225])
})

test('шаги с привязкой: на своём слове чуть раньше, остальные — между соседями', () => {
  const spoken = ['задача', 'в', 'очереди', 'воркер', 'берет', 'ее', 'и', 'шлет', 'на', 'карту'].map((word, i) => ({ word, frame: 20 + i * 20 }))
  const window = { from: 10, to: 250 }
  // слово «берёт» звучит с кадра 100 → шаг на 97; «карту» — 200 → 197
  assert.deepEqual(stepFrames([null, 'берёт', null, 'карту', null], window, spoken), [10, 97, 147, 197, 250])
  // Одно слово дважды: второй шаг ищет его после первого.
  const twice = [{ word: 'да', frame: 30 }, { word: 'нет', frame: 60 }, { word: 'да', frame: 90 }]
  assert.deepEqual(stepFrames(['да', 'да'], window, twice), [27, 87])
  // Слова нет среди звучащих (рилс обрезал сцену) — шаг без привязки, а не ошибка.
  assert.deepEqual(stepFrames(['берёт', 'отсутствует'], window, spoken), [97, 250])
})

test('кегль: текст влезает в коробку, длинный — мельче, не мельче предела', () => {
  assert.equal(countLines('одно два три', 1000, 50), 1)
  assert.ok(countLines('одно два три четыре пять шесть', 300, 50) >= 3)
  const short = fitText('коротко', 800, 100, 60, 20)
  const long = fitText('очень длинный текст, который не влезет в одну строку крупно', 800, 100, 60, 20)
  assert.equal(short, 60)
  assert.ok(long < short && long >= 20)
  assert.equal(fitText('x'.repeat(500), 100, 10, 60, 20), 20)
  // Слово не рвётся: «Очередь» в узкой коробке — мельче, даже если по высоте влезли бы две строки.
  assert.ok(fitText('Очередь', 200, 300, 60, 20) * 7 * 0.58 <= 200)
})

// ───────────────────────────── вопрос: пауза в длине сцены ─────────────────────────────

test('план: сцена с вопросом длиннее на паузу и показ ответа', async () => {
  const manifest = parseLesson(await readFile(lessonUrl, 'utf8'))
  const quiz = sceneBricks(manifest.scenes[6].code)
  assert.equal(brickHoldSeconds(quiz), 4.5) // пауза 3 + показ ответа 1,5
  const voice: VoiceTrack = {
    version: 1,
    lessonId: manifest.id,
    sourceSha256: manifest.source.sha256,
    provider: 'silence',
    clips: manifest.scenes.map((s) => ({ id: s.lineId, file: `${s.lineId}.wav`, seconds: 4 })),
  }
  const profile = JSON.parse(await readFile(new URL('../profiles/youtube-16x9.json', import.meta.url), 'utf8'))
  const props = planFilm({ manifest, voice, profile, reel: null })
  const plain = props.scenes[5].durationInFrames
  assert.equal(props.scenes[6].durationInFrames - plain, 4.5 * profile.fps)
  // Субтитры покрывают только голос: на паузе зритель думает в тишине без подписи.
  assert.equal(props.scenes[6].captions.at(-1)!.to, 4 * profile.fps)
})

// ───────────────────────────── схема: геометрия ─────────────────────────────

test('схема: узлы внутри коробки и не налезают; ряд в вертикали становится столбцом', () => {
  const row = brick('схема', 'узел: a "Очередь задач"\nузел: b "Воркер"\nузел: c "Видеокарта"\nузел: d "База"') as DiagramBrick
  const u = 10.8
  for (const [w, h, wide] of [[1700, 640, true], [960, 1100, false]] as const) {
    const L = layoutDiagram(row, w, h, u, wide)
    assert.equal(L.transposed, !wide)
    const boxes = [...L.pos.values()]
    for (const p of boxes) {
      assert.ok(p.x - L.nodeW / 2 >= -0.5 && p.x + L.nodeW / 2 <= w + 0.5, `узел в коробке по ширине (${w}×${h})`)
      assert.ok(p.y - L.nodeH / 2 >= -0.5 && p.y + L.nodeH / 2 <= h + 0.5, `узел в коробке по высоте (${w}×${h})`)
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const apart = Math.abs(boxes[i].x - boxes[j].x) >= L.nodeW || Math.abs(boxes[i].y - boxes[j].y) >= L.nodeH
        assert.ok(apart, `узлы ${i} и ${j} не налезают (${w}×${h})`)
      }
    }
    assert.ok(L.font >= 3 * u, 'подпись узла не мельче 3 u')
  }
})

test('схема: узел растёт под подпись в три-четыре строки, а схема уменьшается целиком и остаётся в коробке', () => {
  const long = 'Воркер берёт задачу из очереди и отправляет её в ComfyUI с номером'
  const d = brick('схема', `узел: a "Очередь"\nузел: b "${long}"\nузел: c "Видеокарта и её кэш в памяти"\nстрелка: a -> b\nстрелка: b -> c`) as DiagramBrick
  const u = 10.8
  for (const [w, h, wide] of [[1700, 640, true], [840, 700, false], [840, 420, false], [1700, 300, true]] as const) {
    const L = layoutDiagram(d, w, h, u, wide)
    const label = d.nodes.find((n) => n.id === 'b')!.label
    const lines = countLines(label, L.nodeW - u * 3, L.font, 0.74)
    assert.ok(lines * L.font * 1.12 + u * 2 <= L.nodeH + 0.5, `подпись в ${lines} строк влезает в узел (${w}×${h})`)
    assert.ok(lines * L.font * 1.12 + u * 2 <= L.heights.get('b')! + 0.5, `узел b по своей высоте (${w}×${h})`)
    for (const [id, p] of L.pos) {
      const [x0, x1] = [(p.x - L.nodeW / 2) * L.scale, (p.x + L.nodeW / 2) * L.scale]
      const [y0, y1] = [(p.y - L.heights.get(id)! / 2) * L.scale, (p.y + L.heights.get(id)! / 2) * L.scale]
      assert.ok(x0 >= -0.5 && x1 <= w + 0.5 && y0 >= -0.5 && y1 <= h + 0.5, `узел в коробке после масштаба (${w}×${h})`)
    }
  }
})

test('схема: стрелка через узел огибает его дугой, а не идёт под ним', () => {
  // Столбец a, b, c и возврат c → a: прямая прошла бы под b (lantern, «Известные шероховатости»).
  const d = brick('схема', 'узел: a "Очередь" 0 0\nузел: b "Воркер" 0 1\nузел: c "Карта" 0 2\nстрелка: a -> b\nстрелка: b -> c\nстрелка: c -> a "снова"') as DiagramBrick
  const u = 10.8
  const L = layoutDiagram(d, 840, 1000, u, false)
  const b = L.pos.get('b')!
  const inside = (x: number, y: number) => Math.abs(x - b.x) < L.nodeW / 2 && Math.abs(y - b.y) < L.nodeH / 2
  const back = edgeRoute(L, d, 'c', 'a', u)
  assert.ok(back.control !== null, 'возврат — дугой')
  for (let t = 0; t <= 1; t += 0.02) {
    const q = (a: number, c: number, e: number) => (1 - t) ** 2 * a + 2 * (1 - t) * t * c + t ** 2 * e
    const [x, y] = [q(back.x1, back.control!.x, back.x2), q(back.y1, back.control!.y, back.y2)]
    assert.ok(!inside(x, y), `дуга не заходит в узел b (t=${t.toFixed(2)})`)
  }
  // Соседние узлы — прямой стрелкой.
  assert.equal(edgeRoute(L, d, 'a', 'b', u).control, null)
})

test('схема: дуга возврата и её подпись остаются в коробке, узлы ради неё уже', () => {
  // Ряд из пяти узлов с возвратом в 9:16 становится столбцом; дуга справа раньше уходила за край на 190 px.
  const d = brick('схема', 'узел: a "Файл"\nузел: b "Очередь"\nузел: c "Воркер"\nузел: d "Карта"\nузел: e "Папка"\nстрелка: a -> b\nстрелка: b -> c\nстрелка: c -> d\nстрелка: d -> e\nстрелка: e -> b "снова"') as DiagramBrick
  const u = 10.8
  for (const [w, h, wide] of [[840, 560, false], [1700, 600, true]] as const) {
    const L = layoutDiagram(d, w, h, u, wide)
    const b = diagramBounds(L, d, u)
    assert.ok(b.left * L.scale >= -0.5 && b.right * L.scale <= w + 0.5, `по ширине: ${b.left * L.scale}…${b.right * L.scale} из ${w}`)
    assert.ok(b.top * L.scale >= -0.5 && b.bottom * L.scale <= h + 0.5, `по высоте: ${b.top * L.scale}…${b.bottom * L.scale} из ${h}`)
    assert.ok(L.font * L.scale >= 2.4 * u, `подпись узла читается с телефона: ${(L.font * L.scale / u).toFixed(2)} u`)
  }
})
