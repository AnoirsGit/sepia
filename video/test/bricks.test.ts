// Кирпичи — чистый расчёт: разбор содержимого, расписание строк лога, события счётчика. Браузер не нужен.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { CodeBlock, CounterBrick, TerminalBrick } from '../src/contract.ts'
import { counterAt, counterEvents, counterFrames, parseBrick, scheduleLog, sceneBricks } from '../src/film/bricks.ts'
import { parseVideoBlock } from '../src/parse/block.ts'

const terminal = (text: string, title = '') => parseBrick({ lang: `кирпич терминал${title ? ' ' + title : ''}`, text }) as TerminalBrick
const counter = (text: string) => parseBrick({ lang: 'кирпич счётчик', text }) as CounterBrick
const lessonUrl = new URL('./fixtures/bricks-lesson.md', import.meta.url)

test('обычный код — не кирпич', () => {
  assert.equal(parseBrick({ lang: 'python', text: 'print(1)' }), null)
  assert.equal(parseBrick({ lang: null, text: '$ ls' }), null)
})

test('неизвестный кирпич — ошибка со списком известных', () => {
  assert.throws(() => parseBrick({ lang: 'кирпич график', text: '1' }), /кирпич «график» не знаю: есть «терминал», «счётчик»/)
})

test('терминал: метки разных видов, дата и доли отброшены в показе, команда отмечена', () => {
  const brick = terminal(
    ['2026-12-17T14:02:11.250Z [w1] взял прогон', '[14:02:12] шаг 1', '14:02:14,5 шаг 2', '$ kill -9 4242', 'Killed', '', '14:02:20 конец'].join('\n'),
    'worker@home',
  )
  assert.equal(brick.title, 'worker@home')
  assert.deepEqual(brick.lines.map((l) => l.stamp), ['14:02:11', '14:02:12', '14:02:14', null, null, null, '14:02:20'])
  assert.deepEqual(brick.lines.map((l) => l.seconds), [0, 0.75, 3.25, null, null, null, 8.75])
  assert.deepEqual(brick.lines.map((l) => l.command), [false, false, false, true, false, false, false])
  assert.equal(brick.lines[0].text, '[w1] взял прогон')
  assert.equal(terminal('просто вывод').title, null)
})

test('терминал: метка без пробела после — это текст; переход через полночь; время назад — ошибка', () => {
  assert.equal(terminal('12:03:04abc').lines[0].stamp, null)
  assert.deepEqual(terminal('23:59:59 a\n00:00:01 b').lines.map((l) => l.seconds), [0, 2])
  assert.throws(() => terminal('12:00:10 a\n12:00:05 b'), /строка 2: время идёт назад/)
  assert.throws(() => terminal('\n  \n'), /пустой лог/)
})

test('расписание лога: по порядку, в окне сцены, долгая пауза сжата', () => {
  // Девять строк раз в секунду, потом минута тишины: пропорционально последняя строка ушла бы на 85 %, а все
  // остальные сбились бы в первые 10 % кадра.
  const text = [...Array.from({ length: 9 }, (_, i) => `12:00:0${i} строка ${i}`), '12:01:08 после паузы'].join('\n')
  const { at, typeFrom } = scheduleLog(terminal(text).lines, 300, 30)
  assert.equal(at[0], 18) // 0,6 с
  assert.equal(at[9], 255) // 85 % от 300
  for (let i = 1; i < at.length; i++) assert.ok(at[i] > at[i - 1], `строка ${i} позже предыдущей`)
  assert.deepEqual(typeFrom, at) // команд нет — набирать нечего
  // Пауза перед последней строкой — три средних, а не шестьдесят секунд.
  const gaps = at.slice(1).map((a, i) => a - at[i])
  assert.ok(gaps[8] / gaps[0] < 3.5, `пауза сжата: ${gaps}`)
})

test('расписание лога: без меток — поровну; команду набирают до её кадра', () => {
  const { at, typeFrom } = scheduleLog(terminal('a\nb\n$ kill -9 4242\nKilled').lines, 330, 30)
  assert.deepEqual(at, [18, 105, 193, 280])
  assert.ok(typeFrom[2] < at[2] && typeFrom[2] >= at[1], 'набор команды начинается после прошлой строки')
  assert.equal(typeFrom[3], at[3])
})

test('счётчик: разбор строк и проверки чисел', () => {
  const brick = counter('отправлено на карту: 21\nкартинок: 20\nсбой: 11 kill -9\nитог: +1 лишняя задача')
  assert.deepEqual(brick, {
    kind: 'счётчик',
    sent: { label: 'отправлено на карту', total: 21 },
    images: { label: 'картинок', total: 20 },
    failure: { after: 11, label: 'kill -9' },
    result: '+1 лишняя задача',
  })
  assert.equal(counter('a: 3\nb: 3').failure, null)
  assert.throws(() => counter('a: 3'), /нужно ровно два числа/)
  assert.throws(() => counter('a: 2\nb: 3'), /меньше, чем картинок/)
  assert.throws(() => counter('a: 4\nb: 3'), /лишние задачи без сбоя/)
  assert.throws(() => counter('a: 4\nb: 3\nсбой: 3'), /сбой после 3 картинок: нужно от 0 до 2/)
  assert.throws(() => counter('a: 3\nb: 3\nчто-то'), /строка 3 не по шаблону/)
})

test('счётчик: события — до сбоя парами, на карте одна задача, после — повтор и остальное', () => {
  const kinds = (b: CounterBrick) => counterEvents(b).map((e) => (e.kind === 'send' ? (e.duplicate ? 'S!' : 'S') : e.kind === 'done' ? 'D' : 'K')).join(' ')
  assert.equal(kinds(counter('s: 4\ni: 3\nсбой: 1')), 'S D S K S! D S D')
  // Исправленная версия: задача, бывшая на карте, забирается без новой отправки.
  assert.equal(kinds(counter('s: 3\ni: 3\nсбой: 1')), 'S D S K D S D')
  assert.equal(kinds(counter('s: 2\ni: 2')), 'S D S D')
})

test('счётчик: состояние по кадрам — пауза на сбое, итог 21 против 20', () => {
  const brick = counter('отправлено на карту: 21\nкартинок: 20\nсбой: 11 kill -9')
  const events = counterEvents(brick)
  const at = counterFrames(events, 450, 30)
  const kill = events.findIndex((e) => e.kind === 'kill')
  assert.ok(at[kill + 1] - at[kill] > 3 * (at[1] - at[0]), 'после сбоя пауза длиннее обычного шага')
  assert.equal(at.at(-1), 360) // 80 % голоса

  const before = counterAt(brick, at[kill] - 1, 450, 30)
  assert.deepEqual([before.sent, before.images, before.killedAt], [12, 11, null])
  const after = counterAt(brick, at[kill], 450, 30)
  assert.equal(after.killedAt, at[kill])
  const end = counterAt(brick, 449, 450, 30)
  assert.deepEqual(end, { sent: 21, duplicates: 1, images: 20, killedAt: at[kill], finished: true })
  assert.equal(counterAt(brick, 0, 450, 30).sent, 0)
})

test('разбор урока: кирпичи проходят проверку и остаются блоками кода', async () => {
  const manifest = parseVideoBlock(await readFile(lessonUrl, 'utf8'), { path: 'fixtures/bricks-lesson.md', language: 'ru' })
  const [one, two] = manifest.scenes
  assert.equal(one.code[0].lang, 'кирпич терминал worker@home — sepia')
  const bricks = [...sceneBricks(one.code), ...sceneBricks(two.code)]
  assert.deepEqual(bricks.map((b) => b.kind), ['терминал', 'счётчик'])
})

test('разбор урока: ошибка в кирпиче и смесь с обычным кодом — ошибки с местом', async () => {
  const text = await readFile(lessonUrl, 'utf8')
  const parse = (markdown: string) => parseVideoBlock(markdown, { path: 'x/y.md', language: 'ru' })
  assert.throws(() => parse(text.replace('картинок: 20', 'картинок: 22')), /^Error: сцена 2: кирпич счётчик: отправлено 21 меньше/)
  const mixed = text.replace('```кирпич счётчик', '```python\nprint(1)\n```\n\n```кирпич счётчик')
  assert.throws(() => parse(mixed), /^Error: сцена 2: в сцене с кирпичом не должно быть обычных блоков кода/)
})

// Тип блока кода из контракта — чтобы тест сломался на typecheck, если контракт поменяет форму.
const _block: CodeBlock = { lang: 'кирпич счётчик', text: 'a: 1\nb: 1' }
void _block
