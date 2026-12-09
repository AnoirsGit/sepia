// Команда `npm run parse -w video -- <урок.md>…`: только разбор, сводка по каждому файлу. Файлов не пишет —
// это проверка формата уроков перед озвучкой и рендером.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BLOCK_SUMMARY, parseVideoBlock } from './block.ts'

const { values, positionals } = parseArgs({ options: { lang: { type: 'string', default: 'ru' } }, allowPositionals: true })
if (positionals.length === 0) {
  console.error('нужен хотя бы один файл: npm run parse -w video -- <урок.md>… [--lang ru]')
  process.exit(1)
}

// `npm run -w video` переходит в папку video/, а путь человек писал от той папки, где запустил npm.
const base = process.env.INIT_CWD ?? process.cwd()
let ok = 0
let bad = 0
let noBlock = 0
let scenes = 0
let reels = 0

for (const path of positionals) {
  try {
    const markdown = await readFile(resolve(base, path), 'utf8')
    // Урок без блока — не ошибка: блок «Для видео» есть не у каждого урока.
    if (!markdown.includes(BLOCK_SUMMARY)) {
      noBlock++
      continue
    }
    const manifest = parseVideoBlock(markdown, { path, language: values.lang })
    console.log(`${path}: сцен ${manifest.scenes.length}, рилсов ${manifest.reels.length}`)
    ok++
    scenes += manifest.scenes.length
    reels += manifest.reels.length
  } catch (error) {
    console.log(`✘ ${path}: ${(error as Error).message}`)
    bad++
  }
}

console.log(`файлов ${positionals.length}: в порядке ${ok}, с ошибками ${bad}, без блока ${noBlock}; сцен ${scenes}, рилсов ${reels}`)
process.exit(bad > 0 ? 1 : 0)
