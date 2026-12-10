// Команда `npm run art -- <урок.md>`: картинки для битов `image` раскадровки через ComfyUI (путь б).
// Звать под замком видеокарты: `flock ~/.cache/gpu.lock npm run art -- <урок.md>`.
// Готовая картинка с тем же ключом (стиль, промпт, seed) второй раз не рисуется: журнал — art/manifest.json.
// Каждую картинку смотрят глазами рядом с текстом сцены и ставят оценку (`--rate`); брак ниже 4 следующий прогон
// перерисует с другим seed. `--depth` считает карты глубины для параллакса (процессор, карта не нужна).
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildGraph, imageKey, lintPrompt, runComfy, waitQueueEmpty, type ArtStyle } from '../art/comfy.ts'
import { depthFile, emptyManifest, rateImage, seedFor, verdict, type ArtManifest } from '../art/manifest.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { checkLessonArt } from '../art/check.ts'
import { lessonId } from '../parse/block.ts'
import { spawnRun } from '../run.ts'

const USAGE = [
  'flock ~/.cache/gpu.lock npm run art -- <урок.md> [--scene N] [--art <раскадровка.json>] [--out data/video] [--force]',
  'npm run art -- <урок.md> --print                      промпты и графы, карта не нужна',
  'npm run art -- <урок.md> --rate "3=5:почему" …        оценка соответствия 1–5; ниже 4 — брак, перерисуется',
  'npm run art -- <урок.md> --depth                      карты глубины для параллакса (SEPIA_DEPTH_PYTHON)',
].join('\n  ')
const base = process.env.INIT_CWD ?? process.cwd()
const exists = (file: string) => readFile(file).then(() => true, () => false)

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      scene: { type: 'string' },
      art: { type: 'string' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      force: { type: 'boolean', default: false },
      print: { type: 'boolean', default: false },
      rate: { type: 'string', multiple: true },
      depth: { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1) throw new Error(`нужен ровно один урок:\n  ${USAGE}`)
  const id = lessonId(resolve(base, positionals[0]!))
  const artFile = values.art === undefined ? join(resolve(base, values.out), id, 'art.json') : resolve(base, values.art)
  const artDir = join(artFile, '..', 'art')
  // Здесь картинок ещё нет — проверяем только формат, без требования файлов.
  const art = checkLessonArt(JSON.parse(await readFile(artFile, 'utf8')), id)
  const style: ArtStyle = JSON.parse(await readFile(join(VIDEO_DIR, 'art', 'style.json'), 'utf8'))
  const manifestFile = join(artDir, 'manifest.json')
  const manifest: ArtManifest = JSON.parse(await readFile(manifestFile, 'utf8').catch(() => JSON.stringify(emptyManifest())))
  const save = async () => {
    await mkdir(artDir, { recursive: true })
    await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
  }

  const images = Object.entries(art.scenes).flatMap(([scene, beats]) =>
    [beats].flat().flatMap((beat) => (beat.kind === 'image' && (values.scene === undefined || values.scene === scene) ? [{ scene, beat }] : [])),
  )
  const report = () => {
    const v = verdict(manifest, images.map((i) => i.beat.file))
    const line = (what: string, files: string[]) => (files.length > 0 ? `\n  ${what}: ${files.join(', ')}` : '')
    console.log(`картинок: ${images.length}` + line('не нарисованы', v.missing) + line('без оценки — посмотрите и поставьте --rate', v.unrated) + line('брак — перерисуются следующим прогоном', v.rejected))
  }

  // Оценка: «3=5:почему» — номер сцены (или имя файла), оценка 1–5, причина.
  if (values.rate !== undefined) {
    for (const r of values.rate) {
      const m = /^([^=]+)=([1-5])(?::(.*))?$/s.exec(r.trim())
      if (m === null) throw new Error(`--rate «${r}»: формат N=оценка:причина, например 3=5:узнаётся тёмная комната`)
      const found = images.filter((i) => i.scene === m[1] || i.beat.file === m[1])
      if (found.length !== 1) throw new Error(`--rate «${r}»: в сцене ${m[1]} ${found.length === 0 ? 'нет картинки' : 'несколько картинок — укажите имя файла'}`)
      rateImage(manifest, found[0]!.beat.file, Number(m[2]), (m[3] ?? '').trim())
    }
    await save()
    report()
    return
  }

  if (values.depth) {
    // Depth-Anything на процессоре: карта не нужна, замок видеокарты не нужен. Окружение Python — снаружи, как у озвучки.
    const python = process.env.SEPIA_DEPTH_PYTHON
    if (!python) throw new Error('для --depth нужна переменная SEPIA_DEPTH_PYTHON: Python с torch и transformers (веса — из кэша Hugging Face)')
    const pairs: string[] = []
    for (const { beat } of images) {
      const png = join(artDir, beat.file)
      if (!(await exists(png))) continue
      // Карта старше картинки — картинку перерисовали после неё (брак), карта от старой: считаем заново.
      const fresh = await Promise.all([stat(png), stat(join(artDir, depthFile(beat.file)))]).then(([p, d]) => d.mtimeMs >= p.mtimeMs, () => false)
      if (!values.force && fresh) continue
      pairs.push(png, join(artDir, depthFile(beat.file)))
    }
    if (pairs.length === 0) return console.log('карты глубины: всё уже посчитано')
    await spawnRun(python, [join(VIDEO_DIR, 'tools', 'depth_map.py'), ...pairs], VIDEO_DIR)
    return
  }

  const template = JSON.parse(await readFile(join(VIDEO_DIR, 'art', style.workflow), 'utf8'))
  const host = process.env.COMFY_URL ?? 'http://127.0.0.1:8188'
  let made = 0
  for (const { scene, beat } of images) {
    if (!beat.prompt) throw new Error(`сцена ${scene}: у картинки art/${beat.file} нет «prompt» — рисовать нечего`)
    const issues = lintPrompt(beat.prompt)
    if (issues.length > 0) throw new Error(`сцена ${scene}, промпт art/${beat.file}: ${issues.join('; ')}`)
    const job = { prompt: beat.prompt, seed: seedFor(manifest, beat.file, beat.seed ?? 1) }
    const key = imageKey(style, job)
    const old = manifest.images[beat.file]
    if (old?.key === key && (await exists(join(artDir, beat.file))) && !values.force) {
      console.log(`сцена ${scene}: art/${beat.file} готова, пропуск`)
      continue
    }
    const graph = buildGraph(template, style, job, `sepia-video/${id.replace('/', '-')}-s${scene}`)
    if (values.print) {
      const positive = Object.values(graph).find((n) => n._meta?.title === 'Positive')!.inputs.text
      console.log(`\nсцена ${scene}: art/${beat.file} (seed ${job.seed}, ${beat.placement ?? 'full'})\n${positive}`)
      continue
    }
    // Своя задача — только в пустую очередь: там бывают задачи владельца и других агентов.
    await waitQueueEmpty(host, { onWait: (busy) => console.log(`  очередь ComfyUI занята (${busy}) — жду…`) })
    const started = Date.now()
    console.log(`сцена ${scene}: рисую art/${beat.file} (seed ${job.seed})…`)
    const png = await runComfy(host, graph)
    await mkdir(artDir, { recursive: true })
    await writeFile(join(artDir, beat.file), png)
    // Новая картинка — новая оценка: старую забываем, отбракованные попытки остаются в истории.
    manifest.images[beat.file] = {
      scene,
      key,
      seed: job.seed,
      prompt: beat.prompt,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      ...(old?.history ? { history: old.history } : {}),
    }
    await save()
    console.log(`  готово за ${manifest.images[beat.file]!.seconds} с`)
    made++
  }
  if (values.print) return
  console.log(`нарисовано: ${made}`)
  report()
}

try {
  await main()
} catch (error) {
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
