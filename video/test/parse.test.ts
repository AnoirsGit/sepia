// Разбор блока «Для видео»: на уроке-образце выходит ровно манифест-образец, а любое нарушение формата —
// ошибка, которая называет место. Урок портится прямо в тесте, чтобы испорченных файлов не было в заготовке.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { LessonManifest } from '../src/contract.ts'
import { parseVideoBlock } from '../src/parse/block.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }

const expected: LessonManifest = manifestJson
const lessonFile = fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url))
const cliFile = fileURLToPath(new URL('../src/parse/cli.ts', import.meta.url))
const lesson = await readFile(lessonFile, 'utf8')

const parse = (markdown: string, path = 'test/fixtures/demo-lesson.md') => parseVideoBlock(markdown, { path, language: 'ru' })

// Заменяет ровно одно вхождение: если образец поменяют и подстроки не станет, тест скажет об этом сам,
// а не пройдёт молча на неиспорченном уроке.
function spoil(from: string, to: string): string {
  assert.equal(lesson.split(from).length - 1, 1, `в образце ровно одно «${from}»`)
  return lesson.replace(from, to)
}

function failsAt(markdown: string, place: string) {
  assert.throws(() => parse(markdown), (error: Error) => {
    assert.ok(error.message.startsWith(`${place}: `), `ожидалось место «${place}», а пришло: ${error.message}`)
    return true
  })
}

test('урок-образец разбирается ровно в манифест-образец', () => {
  assert.deepEqual(parse(lesson), expected)
})

test('id урока — последние два куска пути без .md', () => {
  assert.equal(parse(lesson, 'learn/roadmap-python/01-py-setup.md').id, 'roadmap-python/01-py-setup')
  assert.equal(parse(lesson, 'fixtures/demo-lesson.md').id, 'fixtures/demo-lesson')
  assert.equal(parse(lesson, 'demo-lesson.md').id, 'demo-lesson')
})

test('ошибка: блока нет', () => {
  failsAt(spoil('<!-- private -->\n\n<details>\n', ''), 'блок')
})

test('ошибка: файл не кончается обёрткой блока', () => {
  failsAt(`${lesson}\nхвост после блока\n`, 'блок')
})

test('ошибка: пропущен номер сцены', () => {
  failsAt(spoil('**Сцена 2. ', '**Сцена 3. '), 'сцена 2')
})

test('ошибка: в строке сцены нет «сек»', () => {
  failsAt(spoil('**Сцена 2. Одна десятая, которой нет** · 30 сек ·', '**Сцена 2. Одна десятая, которой нет** · 30 ·'), 'сцена 2')
})

test('ошибка: в строке таблицы сцены три ячейки', () => {
  failsAt(spoil(' | Две строки кода появляются', ' | лишняя ячейка | Две строки кода появляются'), 'сцена 3')
})

test('ошибка: пустой текст диктора', () => {
  const scene3 = expected.scenes[2]!
  failsAt(spoil(`| ${scene3.narration} |`, '|  |'), 'сцена 3')
})

test('ошибка: блок кода не закрыт', () => {
  failsAt(spoil('0.1000000000000000055511151231257827021181583404541015625\n```\n', '0.1000000000000000055511151231257827021181583404541015625\n'), 'сцена 2')
})

test('ошибка: рилс ссылается на сцену, которой нет', () => {
  failsAt(spoil('| 2 | 3 |', '| 2 | 7 |'), 'рилс 2')
})

test('ошибка: фразы «до слов» нет в тексте сцены', () => {
  failsAt(spoil('(до слов «И сразу вопрос»)', '(до слов «Такой фразы нет»)'), 'рилс 1')
})

test('ошибка: название ролика без «ёлочек»', () => {
  failsAt(spoil('«Как правильно сравнивать дробные числа»', 'Как правильно сравнивать дробные числа'), 'шапка')
})

test('ошибка: нет строки «Для кого»', () => {
  failsAt(spoil('**Для кого:** для тех, кто пишет код и хоть раз сравнивал дробные числа.\n\n', ''), 'шапка')
})

test('строка «**Сцена 9…» внутри блока кода остаётся кодом', () => {
  const fake = '**Сцена 9. Не сцена** · 5 сек · рилс: «нет»'
  const manifest = parse(spoil('$ python3 -c "print(0.1 + 0.2)"\n', `$ python3 -c "print(0.1 + 0.2)"\n${fake}\n`))
  assert.deepEqual(manifest.scenes.map((s) => s.number), [1, 2, 3])
  assert.equal(manifest.scenes[0]!.code[0]!.text, `$ python3 -c "print(0.1 + 0.2)"\n${fake}\n0.30000000000000004`)
})

// Команда запускается отдельным процессом, как её зовёт человек. Пути абсолютные: под `npm test -w video`
// npm ставит INIT_CWD в корень репозитория, и относительный путь считался бы оттуда.
const runCli = (...files: string[]) => spawnSync(process.execPath, [cliFile, ...files], { encoding: 'utf8' })

test('команда: на образце — «сцен 3, рилсов 2» и код 0', () => {
  const result = runCli(lessonFile)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /сцен 3, рилсов 2/)
  assert.match(result.stdout, /файлов 1: в порядке 1, с ошибками 0, без блока 0; сцен 3, рилсов 2/)
})

test('команда: испорченный файл — код 1; файл без блока ошибкой не считается', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-parse-'))
  const broken = join(dir, 'broken.md')
  const plain = join(dir, 'plain.md')
  await writeFile(broken, spoil('| 2 | 3 |', '| 2 | 7 |'))
  await writeFile(plain, '# Урок без блока\n')

  const bad = runCli(lessonFile, broken)
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /✘ .*broken\.md: рилс 2: /)
  assert.match(bad.stdout, /файлов 2: в порядке 1, с ошибками 1, без блока 0/)

  const noBlock = runCli(lessonFile, plain)
  assert.equal(noBlock.status, 0, noBlock.stdout)
  assert.match(noBlock.stdout, /файлов 2: в порядке 1, с ошибками 0, без блока 1/)
})
