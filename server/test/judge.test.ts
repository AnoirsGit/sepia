// Шаг 13а: судья-VLM в очереди. Текстовый выход ComfyUI, пайплайн judge-image и разбор вердикта — на подставном
// ComfyUI. Настоящая карта и настоящая модель в тестах не участвуют: проверяется то, что делает sepia с ответом.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun, buildWorkflow, outputExts } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { parseVerdict } from '../src/judge.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const GOOD = '{"pass": true, "score": 8, "reasons": ["лишних пальцев и швов нет"]}'
const BAD = '{"pass": false, "score": 2, "reasons": ["шестой палец на левой руке"]}'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-judge-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png']) await writeFile(join(dataDir, 'uploads', f), PNG)
})
after(async () => { await db?.drop() })

const deps = (comfyUrl: string) => {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl })
  return { pool: db!.pool, config, catalog, comfy: new ComfyClient(comfyUrl, 10) }
}
const judge = () => catalog.items.get('judge-image')!
/** Номер ноды по заголовку: тест адресует граф так же, как sepia, — по `_meta.title`. */
const idOf = (title: string) => Object.entries(judge().workflow).find(([, n]) => n._meta?.title === title)![0]

async function clearLive() {
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
}

// ── Разбор ответа судьи ──────────────────────────────────────────────────────────────────────────────────────────

test('разбор вердикта: строгий JSON — вердикт как есть', () => {
  assert.deepEqual(parseVerdict(GOOD), { verdict: { pass: true, score: 8, reasons: ['лишних пальцев и швов нет'] } })
  assert.deepEqual(parseVerdict('{"pass":false,"score":0,"reasons":["кадр пустой","одна заливка"]}'), { verdict: { pass: false, score: 0, reasons: ['кадр пустой', 'одна заливка'] } })
  // Скобка внутри строки — не конец объекта.
  assert.deepEqual(parseVerdict('{"pass": false, "score": 3, "reasons": ["надпись «}{» вместо слова"]}'), { verdict: { pass: false, score: 3, reasons: ['надпись «}{» вместо слова'] } })
})

test('разбор вердикта: мусор вокруг JSON — вердикт всё равно найден', () => {
  const want = { verdict: { pass: false, score: 2, reasons: ['шестой палец на левой руке'] } }
  for (const text of [
    '```json\n' + BAD + '\n```',
    'Вот моя оценка: ' + BAD + ' Надеюсь, это поможет.',
    '<think>\n</think>\n\n' + BAD,
    '  \n' + BAD + '\n',
  ]) assert.deepEqual(parseVerdict(text), want, text)
})

test('разбор вердикта: битый ответ — понятная причина, а не исключение', () => {
  const cases: Array<[string, RegExp]> = [
    ['нормально вроде', /JSON нет/],
    ['', /пустой/],
    ['{"pass": true, "score": 8, "reasons": ["ок"]', /JSON нет/], // обрезан на max_length: скобка не закрыта
    ["{'pass': True, 'score': 8, 'reasons': ['ок']}", /не JSON/], // словарь Python, а не JSON
    ['{"pass": "да", "score": 8, "reasons": ["ок"]}', /pass/],
    ['{"pass": true, "score": 12, "reasons": ["ок"]}', /score/],
    ['{"pass": true, "score": "8", "reasons": ["ок"]}', /score/],
    ['{"pass": true, "score": 8}', /reasons/],
    ['{"pass": true, "score": 8, "reasons": []}', /reasons/],
    ['{"pass": true, "score": 8, "reasons": [""]}', /reasons/],
    ['{"pass": true, "score": 8, "reasons": ["ок"], "rubric": "artifacts"}', /лишн.*rubric/],
    ['[' + GOOD + ']', /JSON нет|не объект/],
    [GOOD + '\n' + BAD, /несколько/],
  ]
  for (const [text, why] of cases) {
    const got = parseVerdict(text)
    assert.ok('error' in got, `«${text}» должен не пройти, а прошёл: ${JSON.stringify(got)}`)
    assert.match(got.error, why, text)
  }
  // Один и тот же вердикт, повторённый моделью дважды, — не противоречие.
  assert.deepEqual(parseVerdict(GOOD + '\n' + GOOD), { verdict: { pass: true, score: 8, reasons: ['лишних пальцев и швов нет'] } })
})

// ── Пайплайн judge-image ─────────────────────────────────────────────────────────────────────────────────────────

test('judge-image проходит загрузчик: картинка, рубрика — select из четырёх, выход — текст ноды «Verdict»', () => {
  const lp = judge()
  assert.ok(lp, 'пайплайн загружен')
  const p = lp.pipeline
  assert.deepEqual(p.params.map((x) => [x.name, x.type]), [['image', 'image'], ['rubric', 'select'], ['text', 'text']])
  assert.deepEqual(p.params[1]!.options, ['artifacts', 'prompt-match', 'text-garbage', 'blank'])
  assert.equal(p.params[1]!.default, 'artifacts')
  assert.equal(p.params[1]!.compare, true, 'одну картинку можно проверить всеми рубриками одним прогоном (vary)')
  assert.deepEqual(p.each, { param: 'image', max: 500 })
  assert.deepEqual(p.output, { node: 'Verdict', text: 'verdict' })
  const classes = Object.values(lp.workflow).map((n) => n.class_type)
  for (const c of ['LoadImage', 'CLIPLoader', 'TextGenerateV2', 'PreviewAny']) assert.ok(classes.includes(c), `в графе есть ${c}`)
  const loader = Object.values(lp.workflow).find((n) => n.class_type === 'CLIPLoader')!
  assert.equal(loader.inputs.clip_name, 'qwen3vl_4b_fp8_scaled.safetensors')
  const gen = lp.workflow[idOf('Judge')]!
  assert.equal(gen.inputs.sampling_mode, 'off', 'судья без случайности: один и тот же ответ на ту же картинку')
  assert.deepEqual(gen.inputs['images.image1'], [idOf('Judge size'), 0], 'картинка идёт в судью уменьшенной до 1 Мп')
  assert.deepEqual(lp.workflow[idOf('Verdict')]!.inputs.source, [idOf('Judge'), 0])
})

test('judge-image: граф шага — рубрика и описание по заголовкам, вход «Verdict» префиксом не тронут', () => {
  const lp = judge()
  const input = { pipeline: 'judge-image', params: { rubric: 'prompt-match', text: 'рыжий кот на подоконнике' }, items: ['a.png'], vary: null, save: null }
  const wf = buildWorkflow(lp, input, { image: 'sepia/x.png' }, 'sepia/r/1')
  assert.equal(wf[idOf('Input image')]!.inputs.image, 'sepia/x.png')
  assert.equal(wf[idOf('Rubric')]!.inputs.value, 'prompt-match')
  assert.equal(wf[idOf('Description')]!.inputs.value, 'рыжий кот на подоконнике')
  assert.deepEqual(wf[idOf('Verdict')]!.inputs.source, [idOf('Judge'), 0], 'текстовому выходу префикс имени не подставляется')
  assert.ok(!JSON.stringify(wf).includes('sepia/r/1'), 'префикса имени файла в графе нет: файла не будет')
  // Каждая рубрика выбирается своей нодой «Rubric: …» — ровно одной, по точному совпадению ключа.
  for (const key of lp.pipeline.params[1]!.options!) {
    const node = lp.workflow[idOf(`Rubric: ${key}`)]!
    assert.equal(node.class_type, 'RegexReplace')
    assert.equal(node.inputs.regex_pattern, `^${key}$`)
    assert.ok(!/[\\{}]/.test(String(node.inputs.replace).replaceAll('{a}', '')), `рубрика «${key}»: без «\\» и лишних фигурных скобок — их съели бы re.sub и format`)
  }
  assert.match(String(lp.workflow[idOf('Rubric: prompt-match')]!.inputs.replace), /\{a\}/, 'описание подставляется только в рубрику prompt-match')
})

test('текстовый выход в описании: незнакомый вид текста и нода, которой нет, — пайплайн пропускается с причиной', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-judge-pl-'))
  const { readFile } = await import('node:fs/promises')
  const raw = await readFile(join(repoPipelines, 'judge-image', 'pipeline.json'), 'utf8')
  const wf = await readFile(join(repoPipelines, 'judge-image', 'workflow.api.json'), 'utf8')
  for (const [id, output] of [['kind-bad', { node: 'Verdict', text: 'json' }], ['node-bad', { node: 'Нет такой', text: 'verdict' }], ['both-bad', { node: 'Verdict', input: 'source', text: 'verdict' }]] as const) {
    await mkdir(join(dir, id))
    await writeFile(join(dir, id, 'pipeline.json'), JSON.stringify({ ...JSON.parse(raw), id, output }))
    await writeFile(join(dir, id, 'workflow.api.json'), wf)
  }
  const c = await loadPipelines(dir)
  assert.equal(c.items.size, 0)
  const text = c.problems.join('\n')
  assert.match(text, /«kind-bad» пропущен.*output/)
  assert.match(text, /«node-bad» пропущен.*нет ноды с заголовком «Нет такой»/)
  assert.match(text, /«both-bad» пропущен.*output/)
})

test('текстовый выход: расширения файла нет — после перезапуска ComfyUI проверять нечем', () => {
  assert.equal(outputExts(judge(), judge().workflow), null)
})

// ── Прогон на подставном ComfyUI ─────────────────────────────────────────────────────────────────────────────────

test('прогон judge-image: текст из истории ComfyUI → ответ шага с вердиктом; файла нет, карта списана', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    comfy.flags.answers = [GOOD, '```json\n' + BAD + '\n```']
    const run = await createRun(db.pool, judge().pipeline, { pipelineId: 'judge-image', params: { rubric: 'artifacts' }, items: ['a.png', 'b.png'] }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    assert.equal(lease.runId, run.id)
    await executeRun(deps(comfy.url), lease, () => true)
    assert.equal(await finish(db.pool, lease, { status: 'succeeded' }), true)

    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    const [a, b] = detail.steps
    assert.equal(a!.result, null, 'файла у текстового шага нет')
    assert.deepEqual(a!.answer?.verdict, { pass: true, score: 8, reasons: ['лишних пальцев и швов нет'] })
    assert.equal(a!.answer?.text, GOOD, 'текст модели хранится как есть')
    assert.equal(a!.answer?.gpuSeconds, 2.5)
    assert.deepEqual(b!.answer?.verdict, { pass: false, score: 2, reasons: ['шестой палец на левой руке'] }, 'забракованная картинка — тоже готовый шаг: вердикт есть')
    assert.equal(detail.run.spentCredits, 6, '2 шага по 2,5 с карты, каждый вверх до 3')
    assert.deepEqual(await readdir(join(dataDir, 'outputs')).catch(() => []), [], 'в папку результатов ничего не легло')
    assert.equal(comfy.prompts[0]!.prompt[idOf('Rubric')].inputs.value, 'artifacts')
    const done = detail.events.filter((e) => e.type === 'step.succeeded').map((e) => e.payload)
    assert.deepEqual(done.map((p) => p.verdict), [{ pass: true, score: 8 }, { pass: false, score: 2 }], 'в событии — итог судьи без текста')
  } finally {
    await comfy.close()
  }
})

test('кривой ответ судьи: шаг failed с видом bad_answer и началом ответа, карта списана, следующий шаг идёт', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    comfy.flags.answers = ['Картинка нормальная, вроде всё ок.', GOOD]
    const run = await createRun(db.pool, judge().pipeline, { pipelineId: 'judge-image', params: {}, items: ['a.png', 'b.png'] }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 2/, 'прогон дошёл до конца и сказал, сколько упало, — воркер не упал')
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['failed', 'succeeded'])
    const bad = detail.steps[0]!
    assert.equal(bad.failure, 'bad_answer')
    assert.match(bad.error!, /не по схеме: JSON нет.*Картинка нормальная/)
    assert.equal(bad.answer, undefined, 'вердикта нет — и в ответе шага его не выдумали')
    assert.deepEqual(detail.steps[1]!.answer?.verdict?.pass, true)
    assert.equal(detail.run.spentCredits, 6, 'карта считала и кривой ответ — эти секунды списаны')
    const failed = detail.events.find((e) => e.type === 'step.failed')!
    assert.equal(failed.payload.failure, 'bad_answer')
    assert.equal(failed.payload.gpuSeconds, 2.5)
  } finally {
    await comfy.close()
  }
})

test('ComfyUI закончил, а текста от ноды «Verdict» нет — шаг failed с видом no_result', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    comfy.flags.answers = [null]
    const run = await createRun(db.pool, judge().pipeline, { pipelineId: 'judge-image', params: {}, items: ['a.png'] }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.failure, 'no_result')
    assert.match(step.error!, /текста от ноды «Verdict» нет/)
  } finally {
    await comfy.close()
  }
})

test('воркер умер, пока судья считал: следующий забирает текст из истории ComfyUI, второй задачи нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 50 })
  try {
    const run = await createRun(db.pool, judge().pipeline, { pipelineId: 'judge-image', params: {}, items: ['a.png'] }, 600)
    const first = (await claim(db.pool, 'first', 30, { exclusive: true }))!
    await executeRun(deps(comfy.url), first, () => comfy.prompts.length === 0) // «умер», как только задача ушла
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'submitted')
    await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
    const second = (await claim(db.pool, 'second', 30, { exclusive: true }))!
    await executeRun(deps(comfy.url), second, () => true)
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.status, 'succeeded')
    assert.equal(step.answer?.verdict?.pass, true)
    assert.equal(comfy.prompts.length, 1, 'сверка нашла задачу в истории — заново не отправляли')
  } finally {
    await comfy.close()
  }
})

test('ComfyUI перезапустили посреди судьи: текста больше нигде нет — шаг unknown, вслепую не шлём', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 300 })
  try {
    const run = await createRun(db.pool, judge().pipeline, { pipelineId: 'judge-image', params: {}, items: ['a.png'] }, 600)
    const first = (await claim(db.pool, 'first', 30, { exclusive: true }))!
    await executeRun(deps(comfy.url), first, () => comfy.prompts.length === 0)
    comfy.restart() // очередь и история пропали; файла у текстового выхода не бывает
    await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
    const second = (await claim(db.pool, 'second', 30, { exclusive: true }))!
    await assert.rejects(executeRun(deps(comfy.url), second, () => true), /неизвестным исходом: 1/)
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.status, 'unknown')
    assert.equal(step.failure, 'outcome_unknown')
    assert.match(step.error!, /текст ответа живёт только в истории ComfyUI/)
    assert.equal(comfy.prompts.length, 1, 'второй задачи нет')
  } finally {
    await comfy.close()
  }
})
