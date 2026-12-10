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

before(async () => {
  db = await testDb()
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-9b-'))
  const pipelinesDir = join(dataDir, 'pipelines')
  for (const p of [voice]) {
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
  assert.equal(d.run.status, 'succeeded', d.run.error ?? '')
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
