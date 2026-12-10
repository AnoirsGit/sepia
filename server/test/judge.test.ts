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
import { judgeCheck, parseVerdict } from '../src/judge.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'
import type { RunDetail, Step } from '../../shared/types.ts'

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
    '[' + BAD + ']', // список вокруг объекта — тоже обёртка: судят объект, а не то, во что его завернули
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

// ── Сверка судьи с разметкой человека (проба на карте) ─────────────────────────────────────────────────────────

test('сверка судьи: числа урока — «ленивый» судья 95% согласия и ноль пойманных провалов, строгий — TPR 0,8', () => {
  // Пример урока roadmap-ai-native/09-evals, «Ещё случай: проверка судьи»: человек — 5 провалов из 100.
  const human = [...Array(5).fill(false), ...Array(95).fill(true)] as boolean[]
  const lazy = Array(100).fill(true) as boolean[]
  const strict = [...Array(4).fill(false), true, ...Array(3).fill(false), ...Array(92).fill(true)] as boolean[]
  const pairs = (judge: Array<boolean | null>) => human.map((h, i) => ({ human: h, judge: judge[i]! }))
  assert.deepEqual(judgeCheck(pairs(lazy)), { n: 100, tpr: 0, tnr: 1, agreement: 0.95, kappa: 0, noVerdict: 0 })
  const s = judgeCheck(pairs(strict))
  assert.deepEqual([s.tpr, Math.round(s.tnr! * 1000) / 1000, s.agreement, s.kappa], [0.8, 0.968, 0.96, 0.65])
})

test('сверка судьи: нет вердикта (кривой ответ) — не «годна» и не «брак», а ошибка судьи в обе стороны; без провалов в разметке TPR не считается', () => {
  const r = judgeCheck([{ human: false, judge: null }, { human: false, judge: false }, { human: true, judge: null }, { human: true, judge: true }])
  assert.deepEqual(r, { n: 4, tpr: 0.5, tnr: 0.5, agreement: 0.5, kappa: 0.33, noVerdict: 2 })
  const onlyGood = judgeCheck([{ human: true, judge: true }, { human: true, judge: false }])
  assert.equal(onlyGood.tpr, null, 'провалов в разметке нет — ловить нечего, число не выдумываем')
  assert.equal(onlyGood.tnr, 0.5)
  const same = judgeCheck([{ human: true, judge: true }, { human: true, judge: true }])
  assert.equal(same.kappa, null, 'оба всегда говорят одно и то же: случайное совпадение = 1, каппа делила бы на ноль')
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

test('миграция 007 дописывает bad_answer к тому списку, что стоит в базе, и второй раз ничего не делает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { readFile } = await import('node:fs/promises')
  const sql = await readFile(new URL('../../db/migrations/007_bad_answer.sql', import.meta.url), 'utf8')
  const list = async () => {
    const d = (await db!.pool.query<{ d: string }>("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'steps_failure_check'")).rows[0]!.d
    return [...d.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort()
  }
  const before = await list()
  assert.ok(before.includes('bad_answer'), 'после всех миграций вид на месте')
  // Другая ветка добавила свой вид своей миграцией, а нашего ещё нет: наш дописывается, чужой остаётся.
  const other = [...before.filter((x) => x !== 'bad_answer'), 'other_branch_kind']
  await db.pool.query('ALTER TABLE steps DROP CONSTRAINT steps_failure_check')
  // NOT VALID: строки других тестов этого файла уже несут bad_answer, а проверить надо только, что допишет миграция.
  await db.pool.query(`ALTER TABLE steps ADD CONSTRAINT steps_failure_check CHECK (failure IN (${other.map((x) => `'${x}'`).join(', ')})) NOT VALID`)
  await db.pool.query(sql)
  assert.deepEqual(await list(), [...other, 'bad_answer'].sort())
  await db.pool.query(sql) // повтор при следующем старте
  assert.deepEqual(await list(), [...other, 'bad_answer'].sort(), 'второй запуск ничего не меняет')
  // Вернуть как было: остальным тестам файла нужен список ровно как FAILURES.
  await db.pool.query('ALTER TABLE steps DROP CONSTRAINT steps_failure_check')
  await db.pool.query(`ALTER TABLE steps ADD CONSTRAINT steps_failure_check CHECK (failure IN (${before.map((x) => `'${x}'`).join(', ')}))`)
})

// Проба на карте (npm run judge:probe) — разметка и отчёт без сети: проверяется то, что посчитает скрипт.
test('проба судьи: разметка — строка на картинку, кривая строка и дубль — ошибка с номером строки', async () => {
  const { parseLabels } = await import('../src/cli/judge-probe.ts')
  assert.deepEqual(parseLabels('# мои метки\nfs:outputs/a.png\tpass\n\nfs:outputs/b.png\tfail\n'), [
    { item: 'fs:outputs/a.png', human: true },
    { item: 'fs:outputs/b.png', human: false },
  ])
  assert.throws(() => parseLabels('fs:outputs/a.png\tгодна'), /строка 1/)
  assert.throws(() => parseLabels('fs:outputs/a.png pass'), /строка 1/)
  assert.throws(() => parseLabels('fs:outputs/a.png\tpass\nfs:outputs/a.png\tfail'), /строка 2.*дважды/)
  assert.throws(() => parseLabels('# только комментарий\n'), /пустая/)
})

test('проба судьи: отчёт сводит вердикты с разметкой, кривой ответ — «без вердикта», секунды — по ответам', async () => {
  const { report } = await import('../src/cli/judge-probe.ts')
  const step = (item: string, s: Partial<Step>): Step => ({ runId: 'r', seq: 1, kind: 'generate', status: 'succeeded', idempotencyKey: 'r:1', providerJobId: null, item, variant: null, result: null, error: null, failure: null, updatedAt: '', starred: false, ...s }) as Step
  const d = {
    run: { status: 'failed' },
    steps: [
      step('fs:outputs/good.png', { answer: { text: GOOD, verdict: JSON.parse(GOOD), gpuSeconds: 3 } }),
      step('fs:outputs/hand.png', { answer: { text: BAD, verdict: JSON.parse(BAD), gpuSeconds: 5 } }),
      step('fs:outputs/blur.png', { status: 'failed', failure: 'bad_answer', error: 'судья ответил не по схеме: JSON нет' }),
    ],
    events: [],
  } as unknown as RunDetail
  const lines = report(d, [
    { item: 'fs:outputs/good.png', human: true },
    { item: 'fs:outputs/hand.png', human: false },
    { item: 'fs:outputs/blur.png', human: false },
  ])
  assert.match(lines.find((l) => l.includes('hand.png'))!, /\| fail \| fail \| 2 \| 5 \| шестой палец/)
  assert.match(lines.find((l) => l.includes('blur.png'))!, /\| fail \| — \| — \| — \| failed \(bad_answer\)/)
  assert.match(lines.join('\n'), /Картинок 3, без вердикта 1\. Карта: 4 с на картинку/)
  assert.match(lines.join('\n'), /TPR \(поймал брак\) 50% · TNR \(пропустил годное\) 100% · согласие 67%/)
})
