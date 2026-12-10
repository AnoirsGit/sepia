// Код в кадре — чистый расчёт: кегль, перенос, таблицы, яркость строк, порог читаемости. Браузер не нужен.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHAR, LINE_OPACITY, contrastRatio, fitCode, isAligned, panAt, phonePoints, readableFloor, wrapLine } from '../src/film/codefit.ts'

const u = 10.8 // 1080 по короткой стороне — оба формата

test('порог читаемости: 11 pt на телефоне шириной 390 pt — около 30 px при 1080 по короткой стороне', () => {
  assert.equal(Math.round(readableFloor(u)), 30)
  assert.equal(Math.round(phonePoints(30.5, u)), 11)
})

test('таблица и выровненный текст узнаются; код с одним выровненным комментарием — нет', () => {
  const sepia7 = [
    'ключ шага      <run_id>:<seq>',
    'номер задачи   UUID v5 от ключа шага, пишется в базу до POST /prompt',
    'после падения  GET /api/jobs/{номер} → есть: не шлём, ждём',
    '                                     → нет: ищем файл результата',
  ]
  assert.equal(isAligned(sepia7), true)
  assert.equal(isAligned(['a      14   11', 'bb     6    6', 'ccc    3    0']), true)
  assert.equal(isAligned(['│ a │ b │', '│ 1 │ 2 │']), true)
  assert.equal(
    isAligned(['def f(x):', '    key = f"{x}"        # ключ', '    y = g(key)', '    return y', '', '']),
    false,
  )
})

test('перенос: после запятой, с отступом продолжения, ни одна строка не длиннее колонки', () => {
  const line = '    row = conn.execute("SELECT kind FROM steps WHERE run_id = %s", (run_id, seq)).fetchone()'
  const rows = wrapLine(line, 40)
  assert.ok(rows.length >= 2)
  for (const r of rows) assert.ok(r.length <= 40, `«${r}» длиннее 40`)
  assert.ok(rows[1]!.startsWith('        '), 'продолжение глубже исходного отступа')
  // Ничего не потеряно: без пробелов склейка рядов равна строке
  assert.equal(rows.join('').replace(/\s+/g, ''), line.replace(/\s+/g, ''))
})

test('перенос: комментарий за выравнивающими пробелами уходит на свою строку целиком', () => {
  const rows = wrapLine('key = f"{run_id}:{seq}"                 # один ключ на все повторы', 40)
  assert.equal(rows[0], 'key = f"{run_id}:{seq}"')
  assert.ok(rows[1]!.trim().startsWith('# один ключ'))
})

test('перенос: перед оператором, а не посреди имени; без пробелов — режем по колонке', () => {
  const rows = wrapLine('total_charged_value = first_value_name + second_value_name', 30)
  // Имена не рвутся: каждое слово строки целиком лежит в каком-то ряду
  for (const word of 'total_charged_value first_value_name second_value_name'.split(' ')) assert.ok(rows.some((r) => r.includes(word)), rows.join(' | '))
  assert.ok(rows.slice(1).every((r) => /^\s*[=+]/.test(r)), rows.join(' | '))
  const hard = wrapLine('x'.repeat(70), 30)
  assert.deepEqual(hard.map((r) => r.trim().length), [30, 26, 14])
})

const box = (width: number, height = 2000) => ({ width, height, u, wide: false, digits: 2, pad: u * 3.2 })

test('кегль: короткий код — крупно, не крупнее потолка', () => {
  const fit = fitCode(['job = queue.take()', 'job.release()'], box(768))
  assert.equal(fit.mode, 'fit')
  assert.equal(fit.size, u * 4.4)
  assert.equal(fit.rows.length, 2)
})

test('кегль: длинная строка не мельчит шрифт ниже порога — строка переносится, номер строки один', () => {
  const lines = ['def step(conn, run_id, seq, kind, fn):', '    row = conn.execute("SELECT kind, result FROM steps WHERE run_id = %s AND seq = %s", (run_id, seq)).fetchone()', '    return row']
  const fit = fitCode(lines, box(768))
  assert.equal(fit.mode, 'wrap')
  assert.ok(fit.size >= readableFloor(u) - 1e-9)
  assert.ok(fit.readable)
  assert.equal(fit.overflowX, 0)
  // Все ряды влезают в ширину при выбранном кегле
  const gutter = 2 * fit.size * CHAR + u * 3.2
  for (const r of fit.rows) assert.ok(r.text.length * fit.size * CHAR <= 768 - gutter + 0.5, r.text)
  // Первый ряд строки несёт её номер, продолжения — нет
  assert.deepEqual([...new Set(fit.rows.map((r) => r.line))], [0, 1, 2])
  assert.equal(fit.rows.filter((r) => r.first).length, 3)
})

test('таблица не переносится: ужимается до нижнего предела, а что не влезло — едет', () => {
  const table = [
    'первая ошибка в журнале                       прог. вып.',
    'ошибок в журнале нет                            14   11',
    'ответ не пришёл: не нашлась, отправлена снова    3    3',
  ]
  const wideFit = fitCode(table, { ...box(1500), wide: true })
  assert.equal(wideFit.mode, 'fit')
  const narrow = fitCode(table, box(768))
  assert.equal(narrow.mode, 'shrink')
  assert.equal(narrow.rows.length, 3)
  assert.ok(narrow.size < readableFloor(u))
  assert.equal(narrow.readable, false)
  assert.ok(narrow.overflowX > 0)
  // Прокрутка: стоит слева, к концу голоса доезжает до правого края и стоит
  assert.equal(panAt(0, 300, narrow.overflowX), 0)
  assert.equal(panAt(299, 300, narrow.overflowX), narrow.overflowX)
})

test('отступы в узкой колонке ужимаются вдвое, чтобы перенос был реже', () => {
  const fit = fitCode(['if x:', '        y = something_long_enough_to_wrap_in_a_narrow_column(argument_one, argument_two)'], box(768))
  assert.equal(fit.mode, 'wrap')
  assert.ok(fit.rows[1]!.text.startsWith('    y'), fit.rows[1]!.text)
})

test('яркость строк: текущая во всю силу, приглушённые читаются (≥ 3:1), но заметно тише текущей', () => {
  const text = '#f2efe6'
  const bg = '#0f0e12'
  const at = (o: number) => contrastRatio(text, bg, o)
  assert.ok(at(LINE_OPACITY.ahead) >= 3, `впереди ${at(LINE_OPACITY.ahead).toFixed(2)}`)
  assert.ok(at(LINE_OPACITY.current) / at(LINE_OPACITY.ahead) >= 2.5, 'текущая заметно ярче')
  assert.ok(at(LINE_OPACITY.seen) > at(LINE_OPACITY.ahead))
})
