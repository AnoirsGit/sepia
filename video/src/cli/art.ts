// Команда `npm run art -- <урок.md>`: картинки для битов `image` раскадровки через ComfyUI (путь б).
// Звать под замком видеокарты: `flock ~/.cache/gpu.lock npm run art -- <урок.md>`.
// Готовая картинка с тем же ключом (стиль, промпт, seed) второй раз не рисуется: ключи — в art/keys.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildGraph, imageKey, runComfy, type ArtStyle } from '../art/comfy.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { checkLessonArt } from '../art/check.ts'
import { lessonId } from '../parse/block.ts'

const USAGE = 'flock ~/.cache/gpu.lock npm run art -- <урок.md> [--scene N] [--art <раскадровка.json>] [--out data/video] [--force] [--print]'
const base = process.env.INIT_CWD ?? process.cwd()

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      scene: { type: 'string' },
      art: { type: 'string' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      force: { type: 'boolean', default: false },
      print: { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1) throw new Error(`нужен ровно один урок: ${USAGE}`)
  const id = lessonId(resolve(base, positionals[0]!))
  const artFile = values.art === undefined ? join(resolve(base, values.out), id, 'art.json') : resolve(base, values.art)
  const artDir = join(artFile, '..', 'art')
  // Здесь картинок ещё нет — проверяем только формат, без требования файлов.
  const art = checkLessonArt(JSON.parse(await readFile(artFile, 'utf8')), id)
  const style: ArtStyle = JSON.parse(await readFile(join(VIDEO_DIR, 'art', 'style.json'), 'utf8'))
  const template = JSON.parse(await readFile(join(VIDEO_DIR, 'art', style.workflow), 'utf8'))
  const keysFile = join(artDir, 'keys.json')
  const keys: Record<string, string> = JSON.parse(await readFile(keysFile, 'utf8').catch(() => '{}'))
  const host = process.env.COMFY_URL ?? 'http://127.0.0.1:8188'

  let made = 0
  for (const [scene, beats] of Object.entries(art.scenes)) {
    if (values.scene !== undefined && values.scene !== scene) continue
    for (const beat of [beats].flat()) {
      if (beat.kind !== 'image') continue
      if (!beat.prompt) throw new Error(`сцена ${scene}: у картинки art/${beat.file} нет «prompt» — рисовать нечего`)
      const job = { prompt: beat.prompt, seed: beat.seed ?? 1 }
      const key = imageKey(style, job)
      const have = await readFile(join(artDir, beat.file)).then(() => true, () => false)
      if (have && keys[beat.file] === key && !values.force) {
        console.log(`сцена ${scene}: art/${beat.file} готова, пропуск`)
        continue
      }
      const graph = buildGraph(template, style, job, `sepia-video/${id.replace('/', '-')}-s${scene}`)
      if (values.print) {
        console.log(`сцена ${scene}: art/${beat.file} ← ${JSON.stringify(graph)}`)
        continue
      }
      const started = Date.now()
      console.log(`сцена ${scene}: рисую art/${beat.file} (seed ${job.seed})…`)
      const png = await runComfy(host, graph)
      await mkdir(artDir, { recursive: true })
      await writeFile(join(artDir, beat.file), png)
      keys[beat.file] = key
      await writeFile(keysFile, JSON.stringify(keys, null, 2) + '\n')
      console.log(`  готово за ${Math.round((Date.now() - started) / 1000)} с`)
      made++
    }
  }
  console.log(`нарисовано: ${made}. Посмотрите картинки глазами рядом с текстом сцены, потом — npm run video`)
}

try {
  await main()
} catch (error) {
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
