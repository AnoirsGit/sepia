// Запуск рендера: свойства — файлом, картинку и звук собирает Remotion в своём браузере.
// Только для Node: из src/remotion/ этот файл не импортируется, иначе `node:` попадёт в сборку для браузера.
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RenderFilm } from '../contract.ts'
import { spawnRun } from '../run.ts'

// Папка video/: отсюда npx находит команду remotion, а путь к src/remotion/index.ts считается от неё.
export const VIDEO_DIR = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')

export const renderFilm: RenderFilm = async ({ props, audioDir, propsFile, outFile }, run = spawnRun) => {
  await mkdir(dirname(propsFile), { recursive: true })
  await mkdir(dirname(outFile), { recursive: true })
  // Файл свойств остаётся на диске: по нему же человек снимает стоп-кадр или открывает Studio.
  await writeFile(propsFile, JSON.stringify(props, null, 2) + '\n')
  await run(
    'npx',
    ['--no-install', 'remotion', 'render', 'src/remotion/index.ts', 'Film', outFile, '--props=' + propsFile, '--public-dir=' + audioDir],
    VIDEO_DIR,
  )
}
