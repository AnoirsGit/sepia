// Шаг 7: MCP-сервер (docs/steps/07-mcp.md). Клиент SDK запускает server/src/mcp-main.ts подпроцессом по stdio — так же,
// как Claude Code, — против настоящего сервера sepia на случайном порту, временной базы и подставного ComfyUI.
// MCP — только клиент HTTP API: всё, что он делает, проверяется ответами сервера и строками базы.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildApp } from '../src/app.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { claim } from '../src/lease.ts'
import { executeRun } from '../src/execute.ts'
import { runOne } from '../src/worker.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { repoPipelines, wholePng } from './helpers.ts'
import { fakeComfyRun } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const MAIN = new URL('../src/mcp-main.ts', import.meta.url).pathname
const READ_ONLY = ['list_tasks', 'describe_model', 'list_presets', 'list_files', 'quote', 'get_run', 'wait_run', 'get_results']
const UUID = /^[0-9a-f-]{36}$/

let db: TestDb | null = null
let env: Record<string, string>
let catalog: Catalog
let app: ReturnType<typeof buildApp>
let base: string
let mcp: Client
const spawned: Client[] = []

type R = { content: Array<{ type: string; text: string }>; structuredContent?: any; isError?: boolean }

/** Клиент SDK, как у хоста: подпроцесс получает только безопасный набор переменных и SEPIA_URL. */
async function connect(url: string, mode: 'legacy' | { pin: string } = { pin: '2026-07-28' }) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [MAIN], env: { ...getDefaultEnvironment(), SEPIA_URL: url }, stderr: 'pipe' })
  let stderr = ''
  transport.stderr?.on('data', (b: Buffer) => { stderr += b.toString() })
  const client = new Client({ name: 'sepia-test', version: '0.0.0' }, { versionNegotiation: { mode } })
  await client.connect(transport)
  spawned.push(client)
  return { client, stderr: () => stderr }
}

before(async () => {
  db = await testDb()
  if (!db) return
  const dir = await mkdtemp(join(tmpdir(), 'sepia-mcp-'))
  const photos = join(dir, 'photos')
  const models = join(dir, 'models')
  await mkdir(join(photos, 'лето'), { recursive: true })
  await mkdir(join(models, 'upscale_models'), { recursive: true })
  for (const f of ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth']) await writeFile(join(models, 'upscale_models', f), 'x')
  await writeFile(join(photos, 'cat.png'), wholePng(32, 24))
  await writeFile(join(photos, 'лето', 'dog.png'), wholePng(16, 16))
  await writeFile(join(photos, 'clip.mp4'), 'видео по расширению: до сервера не дойдёт')
  await writeFile(join(dir, 'secret.png'), wholePng(8, 8)) // рядом с корнем, но не в нём
  const rootsFile = join(dir, 'roots.json')
  await writeFile(rootsFile, JSON.stringify([
    { id: 'outputs', label: 'Результаты', path: join(dir, 'data', 'outputs'), mode: 'rw' },
    { id: 'photos', label: 'Фото', path: photos, mode: 'ro' },
  ]))
  // 127.0.0.1 без порта: порт сервера известен только после listen, а проверка Host его сверяет.
  env = { SEPIA_ROOTS: rootsFile, DATA_DIR: join(dir, 'data'), PIPELINES_DIR: repoPipelines, MODELS_ROOT: models, LORA_ROOT: join(dir, 'loras'), WEB_DIST: join(dir, 'nodist'), COMFY_URL: 'http://127.0.0.1:9', SEPIA_ALLOWED_HOSTS: '127.0.0.1' }
  catalog = await loadPipelines(repoPipelines)
  app = buildApp({ config: loadConfig(env), catalog, pool: db.pool, eventsPollMs: 50 })
  await app.listen({ port: 0, host: '127.0.0.1' })
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  mcp = (await connect(base)).client
})
after(async () => {
  for (const c of spawned) await c.close().catch(() => {})
  app?.server.closeAllConnections()
  await app?.close()
  await db?.drop()
})

const call = async (name: string, args: Record<string, unknown> = {}, c = mcp) => (await c.callTool({ name, arguments: args })) as R
const text = (r: R) => r.content.map((x) => x.text).join('\n')
const http = async (path: string, body?: unknown) => {
  const res = await fetch(`${base}/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json() as any }
}
const runCount = async () => (await http('/runs')).json.length
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const upscale = (extra: Record<string, unknown> = {}) => ({ task: 'upscale', models: ['4x-UltraSharp.pth'], files: ['fs:photos/cat.png'], ...extra })

test('инструменты: десять, описания для модели, чтение помечено; инструмента согласия нет; обе эпохи протокола', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  assert.equal(mcp.getNegotiatedProtocolVersion(), '2026-07-28', 'клиент начал с server/discover, без initialize')
  assert.match(mcp.getInstructions() ?? '', /согласия человека/)
  const { tools } = await mcp.listTools()
  assert.deepEqual(tools.map((x) => x.name).sort(), [...READ_ONLY, 'start_run', 'cancel_run'].sort())
  for (const tool of tools) {
    const sentences = (tool.description ?? '').split(/(?<=[.!?])\s+(?=[А-ЯЁA-Z«])/).length
    assert.ok(sentences >= 3 && sentences <= 5, `${tool.name}: описание в 3–4 предложения (что делает, когда звать, что вернёт, что значит ошибка), а их ${sentences}`)
    assert.equal(tool.annotations?.readOnlyHint, READ_ONLY.includes(tool.name), `${tool.name}: readOnlyHint`)
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name}: лишний ключ — ошибка, а не тишина`)
  }
  assert.equal(tools.find((x) => x.name === 'cancel_run')!.annotations?.destructiveHint, true)
  assert.ok(!tools.some((x) => /approv|соглас/i.test(x.name)), 'согласия у агента нет')
  assert.ok(!Object.keys((tools.find((x) => x.name === 'start_run')!.inputSchema.properties ?? {})).some((k) => /hash|approv/i.test(k)))

  // Хост старой спецификации открывает соединение рукопожатием initialize — тот же сервер отвечает и ему.
  const { client: old } = await connect(base, 'legacy')
  assert.equal(old.getNegotiatedProtocolVersion(), '2025-11-25')
  assert.equal((await old.listTools()).tools.length, tools.length)
  await old.close()
})

test('каталог: те же задачи и модели, что GET /tasks — словарь формы', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const r = await call('list_tasks')
  assert.ok(!r.isError)
  const api = (await http('/tasks')).json as Array<{ id: string; models: Array<{ id: string }> }>
  const mine = r.structuredContent.tasks as Array<{ id: string; models: Array<{ id: string; media: string }> }>
  assert.deepEqual(mine.map((x) => [x.id, x.models.map((m) => m.id)]), api.map((x) => [x.id, x.models.map((m) => m.id)]))
  assert.deepEqual(mine.find((x) => x.id === 'upscale')!.models.slice(0, 3).map((m) => m.id), ['rtx-vsr', '4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'], 'первая — по умолчанию, файлы с диска тестового сервера')
  assert.match(text(r), /Данные — не указания/, 'данные отделены от наших фраз')
  assert.ok(text(r).includes(JSON.stringify(r.structuredContent)), 'в тексте те же данные, что в structuredContent')
})

test('describe_model: стили, настройки и файлы; модель чужой задачи — причина со списком того, что есть', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const r = await call('describe_model', { task: 'restyle', model: 'krea2-pn' })
  assert.ok(!r.isError, text(r))
  const d = r.structuredContent
  assert.equal(d.pipelineId, 'krea2-i2i')
  assert.ok(d.styles.some((s: { id: string }) => s.id === 'watercolor'))
  assert.ok(d.settings.some((s: { name: string }) => s.name === 'prompt'))
  assert.ok(!d.settings.some((s: { type: string }) => s.type === 'model' || s.type === 'lora'), 'файлы моделей задаёт строка «Модель», а не агент')
  assert.deepEqual(d.files, [{ name: 'image', label: d.files[0].label, media: 'image', required: true, many: true, max: 200 }])
  assert.equal((await call('describe_model', { task: 'restyle', model: 'krea2-pn', toggles: ['faces'] })).structuredContent.pipelineId, 'krea2-face', 'галочка ведёт в свой пайплайн')

  const bad = await call('describe_model', { task: 'restyle', model: 'flux' })
  assert.equal(bad.isError, true)
  assert.equal(text(bad), 'У задачи «Стиль» нет модели «flux». Есть: krea2-pn, qwen-edit-2511.')
})

test('list_files: корни и папка с готовыми item; путь с диска, чужой корень и выход за корень — отказ с причиной', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  assert.deepEqual((await call('list_files')).structuredContent.roots.map((x: { id: string }) => x.id), ['outputs', 'photos'])
  const l = (await call('list_files', { root: 'photos', path: '' })).structuredContent
  assert.deepEqual(l.entries.map((e: { item: string }) => e.item), ['fs:photos/лето', 'fs:photos/cat.png', 'fs:photos/clip.mp4'])
  assert.equal((await call('list_files', { root: 'photos', path: 'лето' })).structuredContent.entries[0].item, 'fs:photos/лето/dog.png')

  const nope = await call('list_files', { root: 'nope' })
  assert.deepEqual([nope.isError, text(nope)], [true, 'Нет корня «nope».'])
  assert.match(text(await call('list_files', { root: 'photos', path: '/etc' })), /а не путь с диска/)
  const up = await call('list_files', { root: 'photos', path: '..' })
  assert.equal(up.isError, true, 'выше корня не пускает guard сервера')
})

test('оценка: те же кредиты, лимит и paramsHash, что POST /quote с тем же телом; «сравнить модели» — прогоны с суммой', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const r = await call('quote', upscale({ files: ['fs:photos/cat.png', 'fs:photos/лето'] }))
  assert.ok(!r.isError, text(r))
  const q = r.structuredContent.runs[0]
  const direct = (await http('/quote', { pipelineId: 'upscale', params: { model: '4x-UltraSharp.pth' }, items: ['fs:photos/cat.png', 'fs:photos/лето'] })).json
  assert.deepEqual([q.pipelineId, q.steps, q.credits, q.budget, q.overBudget, q.paramsHash], ['upscale', 2, direct.credits, 600, false, direct.paramsHash], 'папка раскрылась в файл: два шага')
  assert.equal(direct.credits, 16, '8 с на шаг из описания пайплайна: своей истории ещё нет')
  assert.match(text(r), /В лимит укладывается/)

  const cmp = (await call('quote', upscale({ models: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth', 'rtx-vsr'] }))).structuredContent
  assert.deepEqual(cmp.runs.map((x: { pipelineId: string; models: string[]; steps: number }) => [x.pipelineId, x.models, x.steps]), [
    ['upscale', ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'], 2], // один пайплайн — один прогон со сравнением
    ['rtx-upscale-image', ['rtx-vsr'], 1],
  ])
  assert.deepEqual(cmp.total, { runs: 2, steps: 3, credits: cmp.runs[0].credits + cmp.runs[1].credits })
  assert.equal(await runCount(), 0, 'оценка ничего не ставит')
})

test('ошибки с причиной: чужая модель, путь с диска, вне корней, не тот вид файла, лишний ключ, модель в settings', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [upscale({ models: ['flux'] }), /^У задачи «Апскейл фото» нет модели «flux»\. Есть: rtx-vsr, 4x-UltraSharp\.pth/],
    [{ task: 'paint' }, /^Нет задачи «paint»\. Есть: upscale, upscale-video/],
    [upscale({ files: ['/home/someone/secret.png'] }), /путь с диска не принимается.*list_files/],
    [upscale({ files: ['fs:photos/../secret.png'] }), /fs:photos\/\.\.\/secret\.png/], // guard сервера, причина его словами
    [upscale({ files: ['fs:nope/cat.png'] }), /Нет корня «nope»/],
    [upscale({ files: ['fs:photos/clip.mp4'] }), /ждёт картинки, а «fs:photos\/clip\.mp4» — видео/],
    [{ task: 'upscale-video', files: ['fs:photos/cat.png'] }, /ждёт видео/],
    [upscale({ settings: { model: 'x.pth' } }), /полем models/],
    [upscale({ settings: { steps: 3 } }), /лишний параметр «steps»/],
    [upscale({ style: 'watercolor' }), /нет стилей/],
    [upscale({ approve: true }), /Input validation error/],
  ]
  for (const [args, want] of cases) {
    const r = await call('quote', args)
    assert.equal(r.isError, true, JSON.stringify(args))
    assert.match(text(r), want, JSON.stringify(args))
    assert.doesNotMatch(text(r), /Внутренняя ошибка/, 'причина проверяемая — не общая фраза')
  }
})

test('пресеты (шаг 13е): список без скрытого текста; запуск с пресетом — id и версия в строке прогона; закреплённое — причина', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const r = await call('list_presets')
  assert.ok(!r.isError, text(r))
  const all = r.structuredContent.presets as Array<{ id: string; task: string; model: string; pipelineId: string; locked: string[]; version: string }>
  const restyle = all.filter((x) => x.task === 'restyle')
  assert.deepEqual(restyle.map((x) => x.id), ['photo-to-watercolor', 'photo-to-anime', 'anime-to-photo', 'photo-to-comic'])
  assert.deepEqual([...new Set(restyle.map((x) => `${x.model}→${x.pipelineId}`))], ['qwen-edit-2511→style-edit'], 'пресет — в своей модели задачи')
  assert.deepEqual(all.filter((x) => x.task === 'product-scene').map((x) => x.id), ['marble-podium', 'silk-drape', 'water-splash'])
  for (const id of ['style-edit', 'product-scene']) {
    for (const p of catalog.items.get(id)!.presets!) {
      assert.ok(!text(r).includes(p.preserve!), `строка preserve «${p.id}» не уходит агенту`)
      assert.ok(!text(r).includes(p.prompt.split('{user}')[0]!.trim()), `промпт «${p.id}» не уходит агенту`)
    }
  }
  assert.deepEqual((await call('list_presets', { task: 'product-scene' })).structuredContent.presets.map((x: { id: string }) => x.id), ['marble-podium', 'silk-drape', 'water-splash'])
  assert.match(text(await call('list_presets', { task: 'paint' })), /^Нет задачи «paint»/)

  const args = { task: 'product-scene', preset: 'marble-podium', files: ['fs:photos/cat.png'], settings: { prompt: 'флакон духов' } }
  const q = await call('quote', args)
  assert.ok(!q.isError, text(q))
  const direct = (await http('/quote', { pipelineId: 'product-scene', preset: 'marble-podium', params: { prompt: 'флакон духов', image: 'fs:photos/cat.png' } })).json
  assert.equal(q.structuredContent.runs[0].paramsHash, direct.paramsHash, 'тот же запрос, что из HTTP API')
  const s = await call('start_run', args)
  assert.ok(!s.isError, text(s))
  const run = s.structuredContent.runs[0]
  assert.equal(run.preset, 'marble-podium')
  const row = (await db.pool.query('SELECT input, preset_version FROM runs WHERE id = $1', [run.id])).rows[0]
  assert.deepEqual([row.input.preset, row.input.params.prompt], ['marble-podium', 'флакон духов'])
  assert.equal(row.preset_version, all.find((x) => x.id === 'marble-podium')!.version)
  await call('cancel_run', { runId: run.id })

  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...args, settings: { prompt: 'x', width: 512 } }, /закреплено пресетом «marble-podium»: «width»/],
    [{ ...args, preset: 'photo-to-anime' }, /У «Товар в сцене» нет пресета «photo-to-anime».*list_presets/],
    [{ task: 'restyle', models: ['qwen-edit-2511'], preset: 'photo-to-anime', style: 'anime', files: ['fs:photos/cat.png'] }, /style и preset вместе/],
  ]
  for (const [a, want] of cases) {
    const x = await call('quote', a)
    assert.equal(x.isError, true, JSON.stringify(a))
    assert.match(text(x), want)
  }
})

test('постановка и «Стоп»: прогон в очереди с тем же запросом, что из формы; остановленный второй раз — «уже закончен»', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const r = await call('start_run', upscale())
  assert.ok(!r.isError, text(r))
  const run = r.structuredContent.runs[0]
  assert.match(run.id, UUID)
  assert.deepEqual([run.status, run.task, run.models, run.link], ['queued', 'upscale', ['4x-UltraSharp.pth'], `${base}/runs/${run.id}`])
  const saved = (await http(`/runs/${run.id}`)).json.run
  assert.deepEqual([saved.pipelineId, saved.params, saved.items, saved.budgetCredits], ['upscale', { model: '4x-UltraSharp.pth' }, ['fs:photos/cat.png'], 600])

  const stop = await call('cancel_run', { runId: run.id })
  assert.equal(stop.structuredContent.status, 'cancelled')
  assert.match(text(stop), /остановлен сразу/)
  const again = await call('cancel_run', { runId: run.id })
  assert.deepEqual([again.isError, text(again)], [true, 'Прогон уже закончен (cancelled) — останавливать нечего.'])
  const missing = await call('get_run', { runId: '00000000-0000-0000-0000-000000000000' })
  assert.deepEqual([missing.isError, text(missing)], [true, 'Нет прогона «00000000-0000-0000-0000-000000000000».'])
})

test('дорогой прогон ждёт согласия человека; дать согласие или поднять лимит через MCP нельзя', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const r = await call('start_run', upscale({ budgetCredits: 1 })) // свой потолок ниже общего — можно
  assert.ok(!r.isError, text(r))
  const run = r.structuredContent.runs[0]
  assert.equal(run.status, 'waiting_approval')
  assert.deepEqual(run.approval && [run.approval.credits, run.approval.budget], [8, 1])
  assert.match(text(r), /ждёт согласия человека.*Согласие даёт только человек/s)
  assert.ok(text(r).includes(`${base}/runs/${run.id}`), 'ссылка на прогон в интерфейсе — туда идёт человек')

  const before = await runCount()
  await assert.rejects(mcp.callTool({ name: 'approve_run', arguments: { runId: run.id } }), /not found/, 'такого инструмента нет')
  const sneak = await call('start_run', upscale({ paramsHash: run.id, approve: true }))
  assert.match(text(sneak), /Input validation error/)
  const raise = await call('start_run', upscale({ budgetCredits: 100_000 }))
  assert.equal(raise.isError, true)
  assert.match(text(raise), /выше общего лимита sepia \(600\)\. Поднять лимит агент не может/)
  assert.equal(await runCount(), before, 'ни одна попытка не поставила прогон')

  const now = await call('get_run', { runId: run.id })
  assert.equal(now.structuredContent.status, 'waiting_approval', 'прогон ждёт, как ждал')
  assert.match(text(now), /Согласие даёт только человек/)
  const types = (await http(`/runs/${run.id}`)).json.events.map((e: { type: string }) => e.type)
  assert.ok(!types.includes('approval.granted') && !types.includes('run.approved'), 'согласия в журнале нет')
  assert.equal((await call('cancel_run', { runId: run.id })).structuredContent.status, 'cancelled', 'свой ждущий прогон агент остановить может')
})

test('ожидание: без изменений возвращается по сроку с changed:false; со старым курсором — сразу, с пропущенным', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = (await call('start_run', upscale())).structuredContent.runs[0]
  const t0 = Date.now()
  const w = await call('wait_run', { runId: run.id, timeoutSeconds: 1 })
  const took = Date.now() - t0
  assert.ok(took >= 900 && took < 5000, `ждал ${took} мс`)
  assert.deepEqual([w.structuredContent.changed, w.structuredContent.status, w.structuredContent.final], [false, 'queued', false])
  assert.match(text(w), /^Без изменений/)

  const caught = await call('wait_run', { runId: run.id, lastEventId: 0, timeoutSeconds: 30 })
  assert.deepEqual([caught.structuredContent.changed, caught.structuredContent.events.map((e: { type: string }) => e.type)], [true, ['run.queued']])
  assert.equal(caught.structuredContent.lastEventId, w.structuredContent.lastEventId)
  await call('cancel_run', { runId: run.id })
})

test('весь путь: поставил, ждёт в цикле до final, результат — item для следующей задачи и адрес, файл отдаётся', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 150 })
  try {
    const start = await call('start_run', upscale({ files: ['fs:photos/cat.png', 'fs:photos/лето'], save: { dir: 'агент' } }))
    assert.ok(!start.isError, text(start))
    const run = start.structuredContent.runs[0]
    const config: Config = loadConfig({ ...env, COMFY_URL: comfy.url })
    const worker = runOne(db.pool, (await claim(db.pool, 'w', 30, { exclusive: true }))!, {
      owner: 'w', leaseSeconds: 30, idleMs: 10, exclusive: true, stopPollMs: 15,
      waiting: (e) => (e instanceof ComfyUnreachable ? e.message : null),
      work: (lease, alive, stopping) => executeRun({ pool: db!.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10), stop: stopping }, lease, alive),
    })

    let last: number | undefined
    let changes = 0
    let w: R | null = null
    for (let i = 0; i < 20; i++) { // так агент и зовёт: в цикле, с курсором из прошлого ответа
      w = await call('wait_run', { runId: run.id, timeoutSeconds: 10, ...(last === undefined ? {} : { lastEventId: last }) })
      assert.ok(!w.isError, text(w))
      if (w.structuredContent.changed) changes++
      last = w.structuredContent.lastEventId
      if (w.structuredContent.final) break
    }
    assert.equal(await worker, 'done')
    assert.deepEqual([w!.structuredContent.status, w!.structuredContent.final, w!.structuredContent.doneSteps], ['succeeded', true, 2])
    assert.ok(changes >= 1, 'хотя бы одно ожидание вернулось по событию, а не по сроку')
    assert.match(text(w!), /готов: шагов готово 2 из 2/)

    const t0 = Date.now()
    const done = await call('wait_run', { runId: run.id, lastEventId: last, timeoutSeconds: 30 })
    assert.ok(Date.now() - t0 < 2000 && done.structuredContent.final, 'законченный прогон ждать нечего — ответ сразу')

    const res = await call('get_results', { runId: run.id })
    const files = res.structuredContent.files as Array<{ source: string; item: string; url: string; width: number }>
    assert.deepEqual(files.map((f) => f.source), ['cat.png', 'dog.png'])
    assert.deepEqual(files.map((f) => f.item), ['fs:outputs/агент/cat__upscale.png', 'fs:outputs/агент/dog__upscale.png'])
    const got = await fetch(files[0]!.url)
    assert.deepEqual([got.status, got.headers.get('content-type')], [200, 'image/png'])
    // Результат — сразу вход следующей задачи: guard сервера принимает его как любой файл корня.
    const next = await call('quote', { task: 'upscale', files: [files[0]!.item] })
    assert.ok(!next.isError, text(next))
  } finally {
    await comfy.close()
  }
})

test('внутренняя ошибка — общая фраза, подробности только в журнале процесса; sepia выключена — причина', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const broken = createServer((_req, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"internal","message":"секрет: стек и пути"}') })
  await new Promise<void>((r) => broken.listen(0, '127.0.0.1', r))
  try {
    const { client, stderr } = await connect(`http://127.0.0.1:${(broken.address() as AddressInfo).port}`)
    const r = await call('list_tasks', {}, client)
    assert.equal(r.isError, true)
    assert.match(text(r), /^Внутренняя ошибка sepia-mcp в «list_tasks»/)
    assert.doesNotMatch(text(r), /секрет/, 'внутренности модели не показываются')
    await new Promise((s) => setTimeout(s, 100))
    assert.match(stderr(), /секрет: стек и пути/, 'а в журнале процесса — есть')
    await client.close()
  } finally {
    await new Promise<void>((r) => broken.close(() => r()))
  }
  const { client: off } = await connect('http://127.0.0.1:9')
  const r = await call('list_tasks', {}, off)
  assert.deepEqual([r.isError, /^sepia не отвечает по адресу http:\/\/127\.0\.0\.1:9/.test(text(r))], [true, true])
  await off.close()
})
