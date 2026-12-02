#!/usr/bin/env node
// Импорт своего воркфлоу ComfyUI (UI-формат) в черновик пайплайна sepia. См. docs/import.md.
//   node ops/import-workflow.mjs <ui.json> --id <id> --title "…" [--group krea2 --variant "…"]
//        [--out data/pipelines] [--comfy http://127.0.0.1:8188] [--output <нода>] [--dry-run] [--force]
// Граф в API-формате делает сам фронтенд ComfyUI (мы его только открываем в безголовом браузере): так обход,
// подграфы, Set/Get и reroute решает ComfyUI, а не наш конвертер. В очередь ничего не ставится.
// Выходы: 0 — готово, 1 — ошибка входа или графа, 2 — ComfyUI не отвечает, 3 — нужно указать --output.
import { readFile, writeFile, mkdir, mkdtemp, rm, access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { assignTitles, buildPipeline, cleanGraph, familyOf, ImportError, isSettingsWrite, sanitizeGraph } from '../server/src/importer.ts'
import { checkAgainstWorkflow, pipelineSchema } from '../server/src/pipelines.ts'
import { run as checkPipelines } from '../server/src/cli/check-pipelines.ts'

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: 'string' }, title: { type: 'string' }, group: { type: 'string' }, variant: { type: 'string' },
    'group-label': { type: 'string' }, out: { type: 'string', default: 'data/pipelines' },
    comfy: { type: 'string', default: process.env.COMFY_URL ?? 'http://127.0.0.1:8188' },
    output: { type: 'string' }, vram: { type: 'string' }, est: { type: 'string' },
    browser: { type: 'string', default: process.env.BROWSER_BIN ?? '/usr/bin/brave' },
    'dry-run': { type: 'boolean', default: false }, force: { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
  },
})
const say = (s = '') => console.log(s)
const die = (msg, code = 1) => { console.error(msg); process.exit(code) }

if (a.help || !positionals[0]) die('Использование: node ops/import-workflow.mjs <воркфлоу.json> --id <id> --title "Название" [--group <группа> --variant "подпись"] [--out data/pipelines] [--output <нода>] [--dry-run]\nПодробно: docs/import.md', a.help ? 0 : 1)
if (!a.id || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(a.id)) die('Нужен --id: латиница, цифры, дефис, до 40 знаков (например krea2-face).')
if (!a.title) die('Нужен --title: название действия в sepia.')
if (a.group && !/^[a-z0-9_-]{1,40}$/.test(a.group)) die('--group: латиница, цифры, дефис.')
if (!!a.group !== !!a.variant) die('--group и --variant — только вместе: у варианта группы нужна подпись.')

const src = await readFile(positionals[0], 'utf8').then(JSON.parse, (e) => die(`Не читается файл ${positionals[0]}: ${e.message}`))
const isApi = !Array.isArray(src.nodes) && Object.values(src).every((n) => n && typeof n === 'object' && 'class_type' in n)

async function toApi(wf) {
  try {
    const r = await fetch(`${a.comfy}/system_stats`, { signal: AbortSignal.timeout(3000) })
    if (!r.ok) throw new Error(String(r.status))
  } catch {
    die(`ComfyUI не отвечает на ${a.comfy}. Запустите его (sepia сама его не запускает) и повторите: граф переводит сам ComfyUI.`, 2)
  }
  let chromium
  try {
    ;({ chromium } = createRequire(import.meta.url)('patchright'))
  } catch {
    die('Не найден patchright. Укажите NODE_PATH на папку node_modules, где он стоит (например NODE_PATH=~/.cache/agent-wt/meatsuit/branches/node_modules).')
  }
  const browser = await chromium.launch({ executablePath: a.browser, headless: true, args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    // Фронтенд ComfyUI при загрузке может писать настройки (/api/settings) и userdata (/api/userdata): это
    // состояние владельца, не наше. Все такие записи обрываем, чтение пропускаем.
    await page.route('**/*', (route) => (isSettingsWrite(route.request().method(), route.request().url()) ? route.abort() : route.continue()))
    await page.goto(a.comfy)
    await page.waitForFunction(() => window.app && window.app.graph, null, { timeout: 60000 })
    // patchright по умолчанию исполняет в изолированном мире, а app живёт в основном: четвёртый аргумент — false.
    return await page.evaluate(async (w) => {
      await window.app.loadGraphData(w, true, false)
      return (await window.app.graphToPrompt()).output
    }, wf, undefined, false)
  } finally {
    await browser.close()
  }
}

async function objectInfo() {
  // Полный object_info: по нему отличаем список вариантов от свободной строки. Нет — работает список разрешённых имён.
  try {
    const r = await fetch(`${a.comfy}/object_info`, { signal: AbortSignal.timeout(20000) })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

async function loraFile(graphModel) {
  // Заглушка LoRA Manager (сила 0) — любой настоящий файл LoRA, лучше из той же папки, что модель.
  try {
    const info = await (await fetch(`${a.comfy}/object_info/LoraLoader`, { signal: AbortSignal.timeout(5000) })).json()
    const opts = info.LoraLoader?.input?.required?.lora_name?.[0] ?? []
    const dir = graphModel ? familyOf(graphModel) : undefined
    return opts.find((o) => dir && o.toLowerCase().startsWith(`${dir}/`)) ?? opts[0]
  } catch {
    return undefined
  }
}

try {
  const api = isApi ? src : await toApi(src)
  const firstUnet = Object.values(api).find((n) => n.class_type === 'UNETLoader')?.inputs?.unet_name
  const loraName = await loraFile(typeof firstUnet === 'string' ? firstUnet : undefined)
  const { graph: cleaned, report: c } = cleanGraph(api, { output: a.output, loraName })
  const { graph: titled } = assignTitles(cleaned)
  const { graph, report: s } = sanitizeGraph(titled, a.id, { objectInfo: await objectInfo(), loraName })
  const { pipeline, notes } = buildPipeline(graph, {
    id: a.id, title: a.title, ...(a.group ? { group: { id: a.group, ...(a['group-label'] ? { label: a['group-label'] } : {}) }, variant: a.variant } : {}),
    ...(a.vram ? { vramGb: Number(a.vram) } : {}), ...(a.est ? { estSeconds: Number(a.est) } : {}),
  })

  // Проверка настоящей схемой и сверкой с графом — до записи на диск.
  const parsed = pipelineSchema.safeParse(pipeline)
  if (!parsed.success) die(`Описание не прошло схему: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const errs = checkAgainstWorkflow(parsed.data, graph)
  if (errs.length) die(`Описание не сходится с графом: ${errs.join('; ')}`)

  say(`Воркфлоу: ${positionals[0]}${isApi ? ' (уже в API-формате)' : ''}`)
  say(`Граф: ${Object.keys(api).length} нод → ${Object.keys(graph).length} после чистки. Выход: ${c.output} (${pipeline.output.node}), вид «${pipeline.kind}».`)
  const list = (head, xs) => { if (xs.length) { say(`${head} (${xs.length}):`); for (const x of xs) say(`  - ${x}`) } }
  list('Выброшено (не ведут к результату)', c.dropped)
  list('Обойдено проходных нод', c.passthrough)
  list('LoRA Manager → обычный LoraLoader, сила 0', c.loraManager)
  list('Слито одинаковых загрузчиков', c.merged)
  list('Заменены тексты промптов на нейтральные', s.prompts)
  list('Стёрты прочие строковые входы', s.blanked)
  list('Заменены личные имена файлов', s.files)
  list('Строковые входы оставлены как есть (значения не печатаю; просмотрите глазами)', s.untouched)
  say('Импортированный граф лежит в data/pipelines — вне git, и так задумано. В pipelines/ его не переносите, пока не прочитали workflow.api.json целиком.')
  say(`Параметры (${pipeline.params.length}):`)
  for (const p of pipeline.params) say(`  - ${p.name}: «${p.node}».${p.input}${p.type === 'model' ? ` [${p.kind}${p.family ? `, ${p.family}` : ''}]` : ''}${p.default !== undefined && p.type !== 'text' ? ` = ${p.default}` : ''}`)
  say(`Модели (${pipeline.models.length}):`)
  for (const m of pipeline.models) say(`  - ${m}`)
  if (pipeline.lora) say(`LoRA: семейство «${pipeline.lora.family}», после «${pipeline.lora.after}»`)
  for (const n of notes) say(`! ${n}`)

  const dir = resolve(a.out, a.id)
  if (a['dry-run']) {
    say(`\nПробный запуск: ничего не записано (было бы в ${dir}).`)
  } else {
    let exists = true
    try { await access(join(dir, 'pipeline.json')) } catch { exists = false }
    if (exists && !a.force) die(`В ${dir} уже есть пайплайн. Другой --id или --force, чтобы заменить.`)
    const tmp = await mkdtemp(join(tmpdir(), 'sepia-import-'))
    try {
      await mkdir(join(tmp, a.id))
      await writeFile(join(tmp, a.id, 'workflow.api.json'), JSON.stringify(graph, null, 2) + '\n')
      await writeFile(join(tmp, a.id, 'pipeline.json'), JSON.stringify(parsed.data, null, 2) + '\n')
      say('\nСверка с ComfyUI (check:pipelines):')
      const code = await checkPipelines(a.comfy, tmp, (l) => say(`  ${l}`))
      if (code) say('! Чего-то в ComfyUI не хватает (см. выше) — пайплайн записан всё равно, но не запустится, пока это не поставлено.')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'workflow.api.json'), JSON.stringify(graph, null, 2) + '\n')
      await writeFile(join(dir, 'pipeline.json'), JSON.stringify(parsed.data, null, 2) + '\n')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
    say(`\nЗаписано: ${dir}/{pipeline.json,workflow.api.json}. Перезапустите sepia — действие появится в списке.`)
  }
} catch (e) {
  if (e instanceof ImportError) die(e.message, e.code === 'MANY_OUTPUTS' ? 3 : 1)
  throw e
}
