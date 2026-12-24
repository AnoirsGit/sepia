// Шаг 9б: текст на вход, звук и текст на выход (docs/steps/09b-text-audio.md).
// Пайплайн-команда делится на шаги по строкам: элементы `items` — сами строки, а не имена файлов. Результат шага —
// звук (`kind: 'audio'`, длина `seconds` по ffprobe) или текст (`kind: 'text'`). Программа — подделка
// `fixtures/fake-command.ts`; карту тесты не трогают. Всё — через то, что видит клиент: `POST /quote`, `POST /runs`,
// `GET /runs/:id` и адрес файла результата.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { claim } from '../src/lease.ts'
import { executeRun } from '../src/execute.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import type { RunDetail } from '../../shared/types.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const FAKE = new URL('./fixtures/fake-command.ts', import.meta.url).pathname

let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
let config: Config
let catalog: Catalog

/** Голос-подделка: строка → WAV тишины по 0,1 с на знак. Строка не длиннее 40 знаков, строк не больше 5. */
const voice = {
  id: 'fake-voice', title: 'Подделка-голос', description: 'Строка → звук, без карты', kind: 'audio',
  params: [{ name: 'text', type: 'text', label: 'Фразы', node: 'job', input: 'text', required: true, max: 40 }],
  each: { param: 'text', max: 5 },
  output: { node: 'job', input: 'out' },
  runner: { kind: 'command', argv: [process.execPath, FAKE, '--text', '{param:text}', '--wav', '{out}/line.wav'], ext: 'wav' },
  vramGb: 0, estSeconds: 1, models: [],
}

/** Эхо-подделка: строка → текстовый файл «эхо: <строка>». Так будет выглядеть языковая модель (шаг 9д). */
const echo = {
  ...voice, id: 'fake-echo', title: 'Подделка-эхо', description: 'Строка → текст, без карты', kind: 'tool',
  // Ответы бывают длинными: строка до 3000 знаков — чтобы проверить, как результат держит начало текста.
  params: [{ ...voice.params[0]!, max: 3000 }],
  runner: { kind: 'command', argv: [process.execPath, FAKE, '--text', '{param:text}', '--txt', '{out}/answer.txt'], ext: 'txt' },
}

/**
 * Обычные параметры-тексты, не строки шагов: `prompt` без предела (как промпты графов до шага 9б), `title` — с явным
 * `max: 20`. Предел 10 000 знаков по умолчанию касается только строк `each`; поведение прежних пайплайнов не меняется.
 */
const note = {
  id: 'fake-note', title: 'Подделка-заметка', description: 'Текст-параметр без деления на шаги', kind: 'tool',
  params: [
    { name: 'prompt', type: 'text', label: 'Промпт', node: 'job', input: 'prompt', default: '' },
    { name: 'title', type: 'text', label: 'Заголовок', node: 'job', input: 'title', default: '', max: 20 },
  ],
  output: { node: 'job', input: 'out' },
  runner: { kind: 'command', argv: [process.execPath, FAKE, '--text', '{param:prompt}', '--txt', '{out}/note.txt'], ext: 'txt' },
  vramGb: 0, estSeconds: 1, models: [],
}

before(async () => {
  db = await testDb()
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-9b-'))
  const pipelinesDir = join(dataDir, 'pipelines')
  for (const p of [voice, echo, note]) {
    await mkdir(join(pipelinesDir, p.id), { recursive: true })
    await writeFile(join(pipelinesDir, p.id, 'pipeline.json'), JSON.stringify(p))
  }
  config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: pipelinesDir, MINE_PIPELINES_DIR: join(dataDir, 'нет-своих'), SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), COMFY_URL: 'http://127.0.0.1:9' })
  catalog = await loadPipelines(pipelinesDir)
  app = buildApp({ config, catalog, pool: db?.pool ?? null })
})
after(async () => { await db?.drop() })

/** Поставить прогон по HTTP, отработать его воркером здесь же и прочитать, как его видит клиент. */
async function runThrough(payload: object): Promise<RunDetail> {
  // Итог прогона пишет воркер (worker.ts), его здесь нет: прошлый прогон теста остался бы «идущим», а карта одна.
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
  const res = await app.inject({ method: 'POST', url: '/runs', payload })
  assert.equal(res.statusCode, 201, res.body)
  const lease = (await claim(db!.pool, 'w', 30, { exclusive: true }))!
  assert.equal(lease.runId, res.json().id)
  // ComfyUI команде не нужен: клиент на закрытый порт, любое обращение к нему — ошибка теста.
  await executeRun({ pool: db!.pool, config, catalog, comfy: new ComfyClient('http://127.0.0.1:9', 10) }, lease, () => true)
  return (await app.inject({ url: `/runs/${lease.runId}` })).json() as RunDetail
}

test('ШАГ 9б: три строки — три wav; у каждого результата вид «звук» и длина в секундах', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  assert.ok(catalog.items.has('fake-voice'), catalog.problems.join('\n'))
  const lines = ['Раз.', 'Два слова.', 'Три слова тут.']
  const d = await runThrough({ pipelineId: 'fake-voice', params: {}, items: lines })
  assert.deepEqual(d.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded'], d.steps.map((s) => s.error).join('; '))
  assert.deepEqual(d.steps.map((s) => s.item), lines, 'шаг = строка, по порядку')
  assert.deepEqual(d.steps.map((s) => s.result?.kind), ['audio', 'audio', 'audio'])
  // Подделка пишет 0,1 с тишины на знак: 4, 10 и 14 знаков → 0,4, 1 и 1,4 с. Длину меряет ffprobe по файлу.
  assert.deepEqual(d.steps.map((s) => s.result?.seconds), [0.4, 1, 1.4])
  assert.ok(d.steps.every((s) => s.result!.path.endsWith('.wav')), d.steps.map((s) => s.result?.path).join(', '))
  // Файл отдаётся по адресу из результата как звук — его возьмёт и плеер ленты, и клиент-программа.
  const file = await app.inject({ url: d.steps[2]!.result!.url })
  assert.equal(file.statusCode, 200)
  assert.equal(file.headers['content-type'], 'audio/wav')
  assert.equal(file.rawPayload.length, 44 + 14 * 800 * 2)
})

test('результат-текст: вид «текст», начало текста — в самом результате, файл отдаётся как текст', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const d = await runThrough({ pipelineId: 'fake-echo', params: {}, items: ['Привет, очередь'] })
  const r = d.steps[0]!.result!
  assert.equal(r.kind, 'text')
  assert.equal(r.text, 'эхо: Привет, очередь', 'лента показывает текст сразу, без второго запроса')
  assert.equal(r.seconds, null)
  const file = await app.inject({ url: r.url })
  assert.equal(file.headers['content-type'], 'text/plain; charset=utf-8')
  assert.equal(file.body, 'эхо: Привет, очередь')
})

test('длинный ответ: в результате ровно 500 первых знаков и «…», весь текст — по адресу файла', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  // Кириллица — два байта на знак в UTF-8; «Ж » в начале (пробел — один байт) ставит знаки на нечётные границы байтов.
  const line = 'Ж ' + 'ж'.repeat(2000)
  const d = await runThrough({ pipelineId: 'fake-echo', params: {}, items: [line] })
  assert.equal(d.steps[0]!.status, 'succeeded', d.steps[0]!.error ?? '')
  const r = d.steps[0]!.result!
  // Файл — «эхо: » (5 знаков) и строка (2002 знака). Первые 500 знаков — «эхо: », «Ж » и 493 буквы «ж», дальше «…».
  assert.equal(r.text, 'эхо: Ж ' + 'ж'.repeat(493) + '…')
  const file = await app.inject({ url: r.url })
  assert.equal(file.body, 'эхо: ' + line, 'по адресу — весь текст, без обрезки')
})

test('пустая строка, строка длиннее предела, строк больше each.max — bad_params и в оценке, и в постановке', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const runs = async () => (await db!.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM runs')).rows[0]!.n
  const before = await runs()
  // Предел длины — `max: 40` параметра `text`, предел числа строк — `each.max: 5` (описание `voice` выше).
  const bad: Array<[string, unknown[], RegExp]> = [
    ['пустая', ['Раз.', ''], /строка 2 пустая/],
    ['из одних пробелов', ['   '], /строка 1 пустая/],
    ['длиннее предела', ['Раз.', 'б'.repeat(41)], /строка 2: знаков 41, а можно не больше 40/],
    ['строк больше предела', ['1', '2', '3', '4', '5', '6'], /строк 6, а в этом пайплайне не больше 5/],
  ]
  for (const url of ['/quote', '/runs']) {
    for (const [why, items, message] of bad) {
      const res = await app.inject({ method: 'POST', url, payload: { pipelineId: 'fake-voice', params: {}, items } })
      assert.equal(res.statusCode, 400, `${url}, ${why}: ${res.body}`)
      assert.equal(res.json().error, 'bad_params')
      assert.match(res.json().message, message, `${url}, ${why}`)
    }
  }
  assert.equal(await runs(), before, 'отказанная постановка прогона не создала')
  // Ровно 40 знаков — можно. Строка «fs:…» — просто строка: файлом с диска её никто не раскрывает.
  const ok = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'fake-voice', params: {}, items: ['б'.repeat(40), 'fs:outputs/a.png'] } })
  assert.equal(ok.statusCode, 200, ok.body)
  assert.equal(ok.json().steps, 2)
})

test('обычный параметр-текст: без max не режется пределом строк, с явным max — режется ровно по нему', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  assert.ok(catalog.items.has('fake-note'), catalog.problems.join('\n'))
  const quote = (params: object) => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'fake-note', params } })
  // 10 001 знак: предел 10 000 по умолчанию — для строк `each`, а промпт без `max` остаётся каким был до шага 9б.
  const long = await quote({ prompt: 'п'.repeat(10_001) })
  assert.equal(long.statusCode, 200, long.body)
  // У `title` явный `max: 20` из описания `note`: 21 знак — отказ, 20 — можно.
  const over = await quote({ title: 'т'.repeat(21) })
  assert.equal(over.statusCode, 400, over.body)
  assert.equal(over.json().error, 'bad_params')
  assert.match(over.json().message, /«title»: знаков 21, а можно не больше 20/)
  const exact = await quote({ title: 'т'.repeat(20) })
  assert.equal(exact.statusCode, 200, exact.body)
})

test('/fs/file: текст из своего корня отдаётся, только если это результат шага, — чужие .json и .md в сеть не уходят', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const own = await mkdtemp(join(tmpdir(), 'sepia-own-'))
  await writeFile(join(own, 'token.json'), '{"secret":1}')
  config.roots.push({ ...config.roots[0]!, id: 'own', path: own, mode: 'rw' })
  const d = await runThrough({ pipelineId: 'fake-echo', params: {}, items: ['раз'], save: { root: 'own' } })
  const url = d.steps[0]!.result!.url
  assert.match(url, /\/fs\/file\?root=own/)
  assert.equal((await app.inject({ url })).statusCode, 200, 'результат открывается')
  assert.equal((await app.inject({ url: '/fs/file?root=own&path=token.json' })).statusCode, 404)
})
