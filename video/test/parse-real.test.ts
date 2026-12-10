// Разбор на вариантах разметки из настоящих уроков атласа. Фикстура real-lesson.md — выдержка из двух уроков
// (без личного): шапка с пятой строкой «Построение», сцена с тремя блоками кода, вывод с таблицей Markdown внутри,
// пометка «(сокращено)» под кодом, рилс с обрезанной сценой. Ниже — то, во что урок превращается, если его
// открыть в другом редакторе или прогнать через форматтер: такие правки не должны ломать ролик. И мусор, на
// котором разбор обязан остановиться с понятной ошибкой, а не потерять кусок молча.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseVideoBlock } from '../src/parse/block.ts'

const lesson = await readFile(fileURLToPath(new URL('./fixtures/real-lesson.md', import.meta.url)), 'utf8')
const parse = (markdown: string) => parseVideoBlock(markdown, { path: 'test/fixtures/real-lesson.md', language: 'ru' })

function spoil(from: string, to: string): string {
  assert.equal(lesson.split(from).length - 1, 1, `в фикстуре ровно одно «${from}»`)
  return lesson.replace(from, to)
}

function failsWith(markdown: string, place: string, words: RegExp) {
  assert.throws(() => parse(markdown), (error: Error) => {
    assert.ok(error.message.startsWith(`${place}: `), `ожидалось место «${place}», а пришло: ${error.message}`)
    assert.match(error.message, words)
    return true
  })
}

// Сравнение без отпечатка файла: он у переписанного урока другой по определению.
const content = (markdown: string) => {
  const { source, ...rest } = parse(markdown)
  return rest
}
const reference = content(lesson)

test('настоящий урок: три блока кода в сцене — по порядку, с языками', () => {
  const scene = reference.scenes[0]!
  assert.deepEqual(scene.code.map((b) => b.lang), ['bash', null, 'bash'])
  assert.equal(scene.code[1]!.text, 'cleanup\n0')
})

test('настоящий урок: таблица Markdown внутри блока вывода остаётся кодом', () => {
  const scene = reference.scenes[1]!
  assert.equal(scene.code.length, 2)
  assert.match(scene.code[1]!.text, /\n\|Region\|Q1\|Q2\|\n\|---\|---\|---\|\n/)
  assert.deepEqual(scene.notes, ['(сокращено)'])
})

test('настоящий урок: пятая строка шапки «Построение» не мешает', () => {
  assert.deepEqual(reference.header.titles, ['SIGTERM, SIGKILL и разбор PDF', 'Две сцены из настоящих уроков'])
})

test('настоящий урок: рилс из обрезанной и целой сцены', () => {
  const [first] = reference.reels
  assert.deepEqual(first!.parts.map((p) => [p.scene, p.until]), [[1, 'Проверим'], [2, null]])
  assert.match(first!.parts[0]!.narration, /закрыть соединения и выйти\.$/)
  assert.equal(first!.caption, 'SIGTERM можно поймать ✔✘')
})

// ───────── правки редактора и форматтера: смысл тот же — манифест тот же ─────────

test('переводы строк Windows (CRLF) — тот же манифест', () => {
  assert.deepEqual(content(lesson.replaceAll('\n', '\r\n')), reference)
})

test('нет перевода строки в конце файла или лишние пустые строки — тот же манифест', () => {
  assert.deepEqual(content(lesson.trimEnd()), reference)
  assert.deepEqual(content(`${lesson}\n\n`), reference)
  assert.deepEqual(content(lesson.replace('<!-- /private -->\n', '<!-- /private -->  \n')), reference)
})

test('обёртка без пустых строк или с лишними — тот же манифест', () => {
  assert.deepEqual(content(spoil('<!-- private -->\n\n<details>\n<summary>', '<!-- private -->\n<details>\n\n<summary>')), reference)
  assert.deepEqual(content(spoil('</details>\n\n<!-- /private -->', '</details>\n<!-- /private -->')), reference)
})

test('таблицы после форматтера: «| --- | :--- |», выравнивание пробелами — тот же манифест', () => {
  const formatted = lesson
    .replaceAll('| Текст диктора | Иллюстрация |\n|---|---|', '|  Текст диктора  | Иллюстрация |\n| :--- | --- |')
    .replace('| Рилс | Сцены | Как назвать (варианты) | Подпись на экране |\n|---|---|---|---|', '| Рилс | Сцены | Как назвать (варианты) | Подпись на экране |\n| ---: | --- | --- | --- |  ')
  assert.notEqual(formatted, lesson)
  assert.deepEqual(content(formatted), reference)
})

test('пробелы в конце строк (перенос Markdown двумя пробелами) — тот же манифест', () => {
  assert.deepEqual(content(lesson.replaceAll(/\n(?=\n)/g, '  \n').replaceAll('|\n', '|  \n')), reference)
})

test('символ | в ячейке экранирован \\| — в тексте он есть, ячеек по-прежнему две', () => {
  const manifest = parse(spoil('Обычный `kill` шлёт SIGTERM', 'Обычный `kill \\| cat` шлёт SIGTERM'))
  assert.match(manifest.scenes[0]!.narration, /`kill \| cat` шлёт/)
})

test('блок из четырёх обратных кавычек: ``` внутри — его содержимое, а не конец', () => {
  const inner = '````markdown\nкак выглядит блок:\n```bash\necho hi\n```\n````'
  const manifest = parse(spoil('\n(сокращено)\n', `\n${inner}\n`))
  const block = manifest.scenes[1]!.code.at(-1)!
  assert.deepEqual(block, { lang: 'markdown', text: 'как выглядит блок:\n```bash\necho hi\n```' })
})

// ───────── мусор: остановиться и сказать, где и что ─────────

test('ошибка: вторая строка в таблице сцены — текст потерялся бы молча', () => {
  failsWith(spoil('| `kill` и `kill -9` — в чём разница', '| ещё одна реплика | и ещё кадр |\n| `kill` и `kill -9` — в чём разница'), 'сцена 1', /больше одной строки/)
})

test('ошибка: лишний | в ячейке — подсказка про \\|', () => {
  failsWith(spoil('Обычный `kill` шлёт SIGTERM', 'Обычный `kill | cat` шлёт SIGTERM'), 'сцена 1', /\\\|/)
})

test('ошибка: метка нарезки написана иначе — показать, какую строку ждём', () => {
  failsWith(spoil('**Нарезка на рилсы.**', '**Нарезка на рилсы:**'), 'рилсы', /\*\*Нарезка на рилсы\.\*\*.*\*\*Нарезка на рилсы:\*\*/s)
})

test('ошибка: обёртка сломана — сказать про обёртку, а не «блока нет»', () => {
  failsWith(spoil('<details>\n<summary>', '<summary>'), 'блок', /<details>/)
})

test('блок в ограде ~~~ — тоже код', () => {
  const manifest = parse(spoil('\n(сокращено)\n', '\n~~~text\n```\n~~~\n'))
  assert.deepEqual(manifest.scenes[1]!.code.at(-1), { lang: 'text', text: '```' })
})
