// Шаг 13е: пресеты (docs/steps/13f-presets.md). Человек даёт картинку и пару слов, сервер разворачивает их в скрытый
// промпт и зафиксированные параметры; в прогоне — id пресета и версия входа. Тесты на подделке ComfyUI.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { claim } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog, type LoadedPipeline, type Workflow } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { expand, presetVersion, PresetLocked } from '../src/prompt-presets.ts'
import type { PromptPreset } from '../../shared/types.ts'
import { repoPipelines, testApp } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-prompt-presets-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

const lp = (id: string): LoadedPipeline => catalog.items.get(id)!
const presetOf = (id: string, preset: string): PromptPreset => lp(id).presets!.find((x) => x.id === preset)!
const nodeByTitle = (wf: Workflow, title: string) => Object.values(wf).find((n) => n._meta?.title === title)!

/** Пресет для проверок чистой функции: не из репозитория, чтобы правка presets.json не ломала смысл теста. */
const P = (over: Partial<PromptPreset> = {}): PromptPreset => ({
  id: 't', title: 'Проба', prompt: 'Make it blue. {user}', preserve: 'Preserve: the same composition.', params: { skin: '0.4' }, locked: ['skin'], ...over,
})

/** Тот же JSON с ключами в обратном порядке на всех уровнях. */
function reversed<T>(v: T): T {
  if (Array.isArray(v)) return v.map(reversed) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) as T
  return v
}

// ── Каталог ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('каталог: у style-edit четыре пресета, у product-scene три; в описании пайплайна — без скрытого текста', () => {
  assert.deepEqual(catalog.problems, [])
  assert.deepEqual(lp('style-edit').presets!.map((x) => x.id), ['photo-to-watercolor', 'photo-to-anime', 'anime-to-photo', 'photo-to-comic'])
  assert.equal(lp('product-scene').presets!.length, 3)
  assert.deepEqual(lp('upscale').presets ?? [], [], 'нет presets.json — нет пресетов')
  for (const id of ['style-edit', 'product-scene']) {
    const shown = lp(id).pipeline.promptPresets!
    assert.equal(shown.length, lp(id).presets!.length)
    for (const s of shown) {
      for (const k of Object.keys(s)) assert.ok(['id', 'title', 'hint', 'locked', 'version'].includes(k), `${id}/${s.id}: поле «${k}» наружу не отдаётся`)
      assert.equal(s.version, presetVersion(lp(id), presetOf(id, s.id)))
    }
  }
  assert.equal(lp('upscale').pipeline.promptPresets, undefined)
  assert.equal(lp('upscale').pipeline.version, presetVersion(lp('upscale'), null), 'версия пайплайна — та же формула без пресета')
})

// ── expand: чистая функция ────────────────────────────────────────────────────────────────────────────────────────

test('expand: слова встают на место {user}, preserve — последней строкой, params пресета ложатся поверх', () => {
  const preset = P()
  const out = expand(preset, { prompt: '  осенний   парк ', seed: 7 })
  assert.deepEqual(out, { skin: '0.4', seed: 7, prompt: 'Make it blue. осенний парк.\nPreserve: the same composition.' })
  assert.deepEqual(preset, P(), 'пресет не тронут')
  // своя точка в конце слов не удваивается; слов нет — место просто пропадает
  assert.equal(expand(P(), { prompt: 'осень!' }).prompt, 'Make it blue. осень!\nPreserve: the same composition.')
  assert.equal(expand(P(), {}).prompt, 'Make it blue.\nPreserve: the same composition.')
  // без preserve — только промпт
  assert.equal(expand(P({ preserve: undefined }), { prompt: 'x' }).prompt, 'Make it blue. x.')
  // незакреплённый параметр пресета человек перекрывает; закреплённый — нет (это следующий тест)
  assert.equal(expand(P({ params: { skin: '0.4', megapixels: '1' } }), { megapixels: '1.4' }).megapixels, '1.4')
  // «{user}» в словах человека — просто текст: второй подстановки нет, `$&` не раскрывается
  assert.equal(expand(P({ preserve: undefined }), { prompt: '{user} $& x' }).prompt, 'Make it blue. {user} $& x.')
})

test('expand: закреплённый параметр в запросе — PresetLocked с именами, даже если значение совпадает', () => {
  const preset = P({ params: { skin: '0.4', negative: 'blur' }, locked: ['skin', 'negative'] })
  assert.throws(() => expand(preset, { skin: '1', negative: 'blur', seed: 1 }), (e: unknown) => e instanceof PresetLocked && JSON.stringify(e.names) === '["skin","negative"]')
  assert.throws(() => expand(preset, { skin: '0.4' }), PresetLocked)
  // закреплённый prompt: слов человек не даёт вовсе
  assert.throws(() => expand(P({ prompt: 'Make it blue.', locked: ['prompt'] }), { prompt: 'кот' }), PresetLocked)
})

// ── Версия входа ──────────────────────────────────────────────────────────────────────────────────────────────────

test('presetVersion: правка графа меняет версию, перестановка ключей JSON — нет; без пресета — версия пайплайна', () => {
  const style = lp('style-edit')
  const preset = presetOf('style-edit', 'photo-to-anime')
  const v = presetVersion(style, preset)
  assert.match(v, /^[0-9a-f]{64}$/)
  assert.equal(presetVersion({ ...style, workflow: reversed(style.workflow) }, reversed(preset)), v, 'тот же JSON в другом порядке ключей — та же версия')
  const wf = structuredClone(style.workflow)
  nodeByTitle(wf, 'KSampler').inputs.steps = 5
  assert.notEqual(presetVersion({ ...style, workflow: wf }, preset), v, 'граф поправили — версия другая')
  assert.notEqual(presetVersion(style, { ...preset, prompt: `${preset.prompt} Soft light.` }), v, 'промпт поправили — версия другая')
  assert.notEqual(presetVersion(style, { ...preset, locked: preset.locked.slice(1) }), v, 'контракт (locked) поменяли — версия другая')
  assert.equal(presetVersion(style, { ...preset, title: 'Другая подпись', hint: 'другая подсказка' }), v, 'подпись результата не меняет')
  assert.equal(presetVersion(style, { ...preset, locked: [...preset.locked].reverse() }), v, 'locked — множество: порядок не важен')
  // без пресета: та же формула; от графа зависит, от пресетов — нет
  const bare = presetVersion(style, null)
  assert.notEqual(bare, v)
  assert.notEqual(presetVersion({ ...style, workflow: wf }, null), bare)
  // умолчание параметра меняет граф шага — и версию тоже, а подсказка поля — нет
  const p2 = structuredClone(style.pipeline)
  p2.params.find((x) => x.name === 'megapixels')!.default = '1.4'
  assert.notEqual(presetVersion({ ...style, pipeline: p2 }, preset), v)
  const p3 = structuredClone(style.pipeline)
  p3.params.find((x) => x.name === 'megapixels')!.hint = 'другая подсказка'
  assert.equal(presetVersion({ ...style, pipeline: p3 }, preset), v)
})

// ── Загрузка presets.json ─────────────────────────────────────────────────────────────────────────────────────────

test('сломанный presets.json делает пайплайн проблемой с причиной, остальные живут', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-pp-'))
  const good = JSON.parse(await readFile(join(repoPipelines, 'style-edit', 'presets.json'), 'utf8')) as PromptPreset[]
  const cases: Array<[string, (p: any[]) => void, RegExp, string?]> = [
    ['dup', (p) => p.push({ ...p[0] }), /пресет «photo-to-watercolor» объявлен дважды/],
    ['nolock', (p) => p[0].locked.push('нет'), /закреплён параметр «нет», а его нет в пайплайне/],
    ['noparam', (p) => (p[0].params.нет = '1'), /параметра «нет» нет в пайплайне/],
    ['file', (p) => (p[0].params.image = 'x.png'), /файловый параметр «image»/],
    ['prompt', (p) => (p[0].params.prompt = 'x'), /prompt задаётся шаблоном/],
    ['noslot', (p) => (p[0].prompt = 'Make it blue.'), /нет \{user\}, а prompt не закреплён/],
    ['slotlocked', (p) => p[0].locked.push('prompt'), /есть \{user\}, а prompt закреплён/],
    ['badsel', (p) => (p[0].params.skin = '9'), /не из списка/],
    ['strict', (p) => (p[0].lockd = []), /presets\.json/],
    ['each', (p) => p[0].locked.push('seed'), /each/, 'product-scene'],
  ]
  for (const [name, mutate, , from = 'style-edit'] of cases) {
    const p = from === 'style-edit' ? structuredClone(good) : JSON.parse(await readFile(join(repoPipelines, from, 'presets.json'), 'utf8'))
    mutate(p)
    const meta = JSON.parse(await readFile(join(repoPipelines, from, 'pipeline.json'), 'utf8'))
    meta.id = name
    delete meta.task; delete meta.choices // каталог задач здесь ни при чём
    await mkdir(join(dir, name))
    await writeFile(join(dir, name, 'pipeline.json'), JSON.stringify(meta))
    await writeFile(join(dir, name, 'presets.json'), JSON.stringify(p))
    await cp(join(repoPipelines, from, 'workflow.api.json'), join(dir, name, 'workflow.api.json'))
  }
  // и один целый — он загружается
  await mkdir(join(dir, 'whole'))
  const meta = JSON.parse(await readFile(join(repoPipelines, 'style-edit', 'pipeline.json'), 'utf8'))
  delete meta.task; delete meta.choices
  await writeFile(join(dir, 'whole', 'pipeline.json'), JSON.stringify({ ...meta, id: 'whole' }))
  await writeFile(join(dir, 'whole', 'presets.json'), JSON.stringify(good))
  await cp(join(repoPipelines, 'style-edit', 'workflow.api.json'), join(dir, 'whole', 'workflow.api.json'))
  const c = await loadPipelines(dir)
  assert.deepEqual([...c.items.keys()], ['whole'])
  assert.equal(c.problems.length, cases.length)
  for (const [name, , re] of cases) assert.match(c.problems.find((x) => x.includes(`«${name}»`)) ?? `нет строки про «${name}»`, re)
})

// ── API без базы: /quote, /pipelines ──────────────────────────────────────────────────────────────────────────────

const post = (app: Awaited<ReturnType<typeof testApp>>['app'], url: string, body: object) => app.inject({ method: 'POST', url, payload: body })

test('/quote с пресетом: 200 и свой отпечаток; закреплённое — 422 preset_locked; ошибки запроса — 400', async () => {
  const { app } = await testApp()
  const base = { pipelineId: 'style-edit', preset: 'photo-to-watercolor', params: { prompt: 'осенний парк' }, items: ['a.png'] }
  const ok = await post(app, '/quote', base)
  assert.equal(ok.statusCode, 200, ok.body)
  const plain = (await post(app, '/quote', { pipelineId: 'style-edit', params: { prompt: 'осенний парк' }, items: ['a.png'] })).json()
  const other = (await post(app, '/quote', { ...base, preset: 'photo-to-comic' })).json()
  assert.notEqual(ok.json().paramsHash, plain.paramsHash, 'пресет входит в отпечаток согласия')
  assert.notEqual(ok.json().paramsHash, other.paramsHash)
  assert.equal((await post(app, '/api/quote', base)).json().paramsHash, ok.json().paramsHash, '/api — тот же ответ')

  const locked: Array<[object, RegExp]> = [
    [{ params: { prompt: 'x', skin: '0.4' } }, /«skin»/],
    [{ params: { style_lora_strength: '1', negative: 'x' } }, /«style_lora_strength», «negative»/],
    [{ vary: { param: 'style_lora_strength', values: ['0', '1'] } }, /«style_lora_strength»/],
    [{ nodes: { '21': { steps: 8 } } }, /правки нод/],
    [{ loras: [{ name: 'qwen/x.safetensors', strength: 1 }] }, /свои LoRA/],
  ]
  for (const [extra, re] of locked) {
    const r = await post(app, '/quote', { ...base, ...extra })
    assert.equal(r.statusCode, 422, `${JSON.stringify(extra)} → ${r.body}`)
    assert.equal(r.json().error, 'preset_locked')
    assert.match(r.json().message, re)
  }

  const bad: Array<[object, RegExp]> = [
    [{ preset: 'нет' }, /пресета «нет» у «Смена стиля \(Qwen\)» нет \(есть: photo-to-watercolor/],
    [{ preset: 7 }, /preset — id пресета строкой/],
    [{ params: { preset: 'anime' } }, /набор \(params\.preset\) и пресет \(preset\) вместе/],
    [{ vary: { param: 'preset', values: ['photo', 'anime'] } }, /набор \(params\.preset\) и пресет \(preset\) вместе/],
    [{ params: { prompt: 'x'.repeat(401) } }, /не длиннее 400/],
  ]
  for (const [extra, re] of bad) {
    const r = await post(app, '/quote', { ...base, ...extra })
    assert.equal(r.statusCode, 400, `${JSON.stringify(extra)} → ${r.body}`)
    assert.match(r.json().message, re)
  }
  assert.match((await post(app, '/quote', { pipelineId: 'upscale', preset: 'x', params: { image: 'a.png' } })).json().message, /у «.+» нет пресетов/)

  // «Товар в сцене»: сцена — обязательный параметр, но её даёт пресет; без пресета она по-прежнему обязательна
  const scene = { pipelineId: 'product-scene', params: { image: 'a.png' } }
  assert.equal((await post(app, '/quote', { ...scene, preset: 'marble-podium' })).statusCode, 200)
  assert.match((await post(app, '/quote', scene)).json().message, /нет обязательного параметра «prompt»/)
  assert.equal((await post(app, '/quote', { ...scene, preset: 'marble-podium', params: { image: 'a.png', width: 512 } })).statusCode, 422)
  // vary по незакреплённому — можно: четыре сида одного пресета
  assert.equal((await post(app, '/quote', { ...scene, preset: 'silk-drape', items: [1, 2, 3, 4] })).json().steps, 4)
})

test('GET /pipelines: список пресетов без текста скрытого промпта и строки preserve', async () => {
  const { app } = await testApp()
  for (const url of ['/pipelines', '/api/pipelines', '/pipelines/style-edit', '/pipelines/product-scene']) {
    const body = (await app.inject({ method: 'GET', url })).body
    for (const id of ['style-edit', 'product-scene']) {
      for (const p of lp(id).presets!) {
        for (const part of p.prompt.split('{user}').map((s) => s.trim()).filter((s) => s.length > 20)) assert.ok(!body.includes(part), `${url}: утёк промпт пресета «${p.id}»`)
        if (p.preserve) assert.ok(!body.includes(p.preserve), `${url}: утекла строка preserve «${p.id}»`)
      }
    }
  }
  const style = (await app.inject({ method: 'GET', url: '/pipelines/style-edit' })).json()
  assert.deepEqual(style.promptPresets.map((x: { id: string }) => x.id), ['photo-to-watercolor', 'photo-to-anime', 'anime-to-photo', 'photo-to-comic'])
  assert.ok(style.promptPresets.every((x: { locked: string[] }) => x.locked.includes('style_lora_strength')))
})

// ── С базой: строка прогона и исполнитель на подделке ComfyUI ─────────────────────────────────────────────────────

const execDeps = (comfyUrl: string) => {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl, SEPIA_ROOTS: join(dataDir, 'нет-roots.json') })
  return { pool: db!.pool, config, catalog, comfy: new ComfyClient(comfyUrl, 10) }
}
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")

test('POST /runs с пресетом: строка прогона хранит id и версию, в ответе и в /runs/:id нет скрытого текста', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const app = buildApp({ config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), WEB_DIST: join(dataDir, 'nodist') }), catalog, pool: db.pool })
  const preset = presetOf('style-edit', 'photo-to-anime')
  const res = await post(app, '/runs', { pipelineId: 'style-edit', preset: preset.id, params: { prompt: 'кот на крыше' }, items: ['a.png'], budgetCredits: 10_000 })
  assert.equal(res.statusCode, 201, res.body)
  const run = res.json()
  assert.equal(run.preset, preset.id)
  assert.equal(run.presetVersion, presetVersion(lp('style-edit'), preset))
  assert.deepEqual(run.params, { prompt: 'кот на крыше' }, 'в прогоне — слова человека, а не развёрнутый промпт')
  const row = (await db.pool.query('SELECT input, preset_version FROM runs WHERE id = $1', [run.id])).rows[0]
  assert.equal(row.input.preset, preset.id)
  assert.equal(row.preset_version, run.presetVersion)
  const detail = (await app.inject({ method: 'GET', url: `/runs/${run.id}` })).body
  assert.ok(!detail.includes(preset.preserve!) && !detail.includes(preset.prompt.split('{user}')[0]!.trim()), 'скрытый текст не уходит в API прогона')

  // прогон без пресета: preset — null, версия — версия пайплайна (та же формула)
  const plain = (await post(app, '/runs', { pipelineId: 'style-edit', params: {}, items: ['a.png'], budgetCredits: 10_000 })).json()
  assert.equal(plain.preset, null)
  assert.equal(plain.presetVersion, presetVersion(lp('style-edit'), null))
  // закреплённое — 422, и в очередь ничего не встало
  const before = (await db.pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n
  const locked = await post(app, '/runs', { pipelineId: 'style-edit', preset: preset.id, params: { skin: '1' }, items: ['a.png'] })
  assert.equal(locked.statusCode, 422)
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n, before)
  await app.close()
})

test('исполнитель: подставной ComfyUI получает развёрнутый промпт в ноде «Style instruction» и закреплённые значения', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    const style = lp('style-edit')
    const preset = presetOf('style-edit', 'photo-to-anime')
    const req = { pipelineId: 'style-edit', preset: preset.id, params: { prompt: 'кот на крыше' }, items: ['a.png'] }
    const original = nodeByTitle(style.workflow, 'Style instruction').inputs.prompt
    const run = await createRun(db.pool, style.pipeline, req, 600, undefined, undefined, presetVersion(style, preset))
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    assert.equal(lease.runId, run.id)
    await executeRun(execDeps(comfy.url), lease, () => true)
    assert.equal(comfy.prompts.length, 1)
    const sent = comfy.prompts[0]!.prompt as Workflow
    const want = expand(preset, req.params)
    assert.equal(nodeByTitle(sent, 'Style instruction').inputs.prompt, want.prompt)
    assert.match(String(want.prompt), /кот на крыше\.\nPreserve: /)
    assert.equal(nodeByTitle(sent, 'Style LoRA').inputs.lora_name, preset.params.style_lora)
    assert.equal(nodeByTitle(sent, 'Style LoRA').inputs.strength_model, Number(preset.params.style_lora_strength), 'строка силы — числом, как у наборов')
    assert.equal(nodeByTitle(sent, 'Negative').inputs.prompt, preset.params.negative)
    assert.equal(nodeByTitle(style.workflow, 'Style instruction').inputs.prompt, original, 'граф пайплайна не испорчен: развёрнут промпт в копии')
    assert.deepEqual((await getRun(db.pool, run.id))!.steps.map((s) => s.status), ['succeeded'])
  } finally {
    await comfy.close()
  }
})

test('пресет поправили после постановки: прогон не идёт на карту, причина — словами', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    const style = lp('style-edit')
    const preset = presetOf('style-edit', 'photo-to-comic')
    // версия при постановке — от прежнего текста пресета; каталог воркера уже новый
    const old = presetVersion(style, { ...preset, prompt: `${preset.prompt} Old wording.` })
    await createRun(db.pool, style.pipeline, { pipelineId: 'style-edit', preset: preset.id, params: {}, items: ['a.png'] }, 600, undefined, undefined, old)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(execDeps(comfy.url), lease, () => true), /пресет «photo-to-comic» изменился после постановки/)
    assert.equal(comfy.prompts.length, 0, 'в ComfyUI ничего не ушло')
  } finally {
    await comfy.close()
  }
})
