// Тема кадра — одно место с палитрой, шрифтами, отступами и скоростями. Проверяем то, что глазом легко пропустить:
// контраст текста на всех подложках, размеры не мельче первого ролика, шрифты лежат в репо с лицензией OFL.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { FilmProps } from '../src/contract.ts'
import { introFrames } from '../src/film/plan.ts'
import { contrast, theme } from '../src/film/theme.ts'

const FONTS_DIR = new URL('../fonts/', import.meta.url)

test('контраст: основной текст ≥ 7, вторичный и смысловые цвета ≥ 4,5 на каждой подложке', () => {
  const c = theme.color
  for (const under of [c.background, c.card, c.code, c.terminal, c.bar]) {
    assert.ok(contrast(c.text, under) >= 7, `текст на ${under}: ${contrast(c.text, under).toFixed(2)}`)
    for (const fg of [c.dim, c.accent, c.good, c.bad, c.info]) {
      assert.ok(contrast(fg, under) >= 4.5, `${fg} на ${under}: ${contrast(fg, under).toFixed(2)}`)
    }
  }
  // Тёмный текст на акцентной плашке (подпись рилса, номер текущего шага) и на тревоге («kill -9»).
  assert.ok(contrast(c.background, c.accent) >= 7)
  assert.ok(contrast(c.background, c.alarm) >= 4.5)
})

test('вторичный текст не тусклее, чем в первом ролике', () => {
  // Первый ролик: #a8a296 на #17161b и на карточке #232129.
  assert.ok(contrast(theme.color.dim, theme.color.background) >= contrast('#a8a296', '#17161b'))
  assert.ok(contrast(theme.color.dim, theme.color.card) >= contrast('#a8a296', '#232129'))
})

test('кегли кадра не мельче первого ролика', () => {
  // Первый ролик (доли u): название урока 2,4, «СЦЕНА N» 2,2, заголовок сцены 4,6, субтитры 4.
  assert.ok(theme.size.lesson >= 2.4)
  assert.ok(theme.size.kicker >= 2.2)
  assert.ok(theme.size.title >= 4.6 && theme.size.titleTall >= 4.6)
  assert.ok(theme.size.caption >= 4)
})

test('contrast: чёрный на белом — 21, цвет сам с собой — 1', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21)
  assert.equal(contrast('#e3b65f', '#e3b65f'), 1)
})

test('титул: у ролика есть, у рилса нет — первые секунды рилса решают, досмотрят ли его', () => {
  const base = { profile: { fps: 30 } } as unknown as FilmProps
  assert.equal(introFrames({ ...base, overlay: null }), Math.round(theme.motion.introSeconds * 30))
  assert.equal(introFrames({ ...base, overlay: 'подпись рилса' }), 0)
})

test('шрифты лежат в репо, у каждого рядом лицензия OFL', async () => {
  const files = await readdir(FONTS_DIR)
  const fonts = files.filter((f) => f.endsWith('.ttf'))
  assert.deepEqual(fonts.sort(), Object.values(theme.font.files).sort())
  for (const font of fonts) {
    // Строка лицензии зашита в таблицу имён шрифта (UTF-16BE): проверяем сам файл, а не только соседний текст.
    const bytes = await readFile(new URL(font, FONTS_DIR))
    assert.ok(bytes.includes(Buffer.from('SIL Open Font License', 'utf16le').swap16()), `${font}: в файле нет OFL`)
    const license = font.replace(/-.*$/, '') + '-OFL.txt'
    assert.ok(files.includes(license), `${font}: рядом нет ${license}`)
    assert.match(await readFile(new URL(license, FONTS_DIR), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/)
  }
})
