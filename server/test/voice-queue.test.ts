// Шаг 9г: голос в очереди (docs/steps/09g-voice-in-queue.md).
// Пайплайн-команда может лежать в чужой папке (MINE_PIPELINES_DIR) рядом со своей программой: `{dir}` в argv —
// абсолютный путь папки этого пайплайна. Так закрытый клиент держит свой пайплайн у себя, а sepia про него не знает.
// Программа — подделка `fixtures/fake-command.ts` за скриптом в чужой папке; карту тесты не трогают.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { claim } from '../src/lease.ts'
import { executeRun } from '../src/execute.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import type { RunDetail } from '../../shared/types.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'
import { repoPipelines } from './helpers.ts'

const FAKE = new URL('./fixtures/fake-command.ts', import.meta.url).pathname

let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
let config: Config
let catalog: Catalog
let foreign: string

/** Голос из чужой папки: программа `say` лежит рядом с pipeline.json и зовётся через `{dir}`, и сама, и её файл. */
const sayVoice = {
  id: 'say-voice', title: 'Голос из чужой папки', description: 'Строка → звук, без карты', kind: 'audio',
  params: [{ name: 'text', type: 'text', label: 'Фразы', node: 'job', input: 'text', required: true, max: 40 }],
  each: { param: 'text', max: 5 },
  output: { node: 'job', input: 'out' },
  runner: { kind: 'command', argv: ['{dir}/say', '--text', '{param:text}', '--wav', '{out}/line.wav'], ext: 'wav' },
  vramGb: 0, estSeconds: 1, models: [],
}

/** `{dir}` не в argv, а в значении по умолчанию: путь папки — дело программы, а не параметра запроса. */
const dirInDefault = {
  ...sayVoice, id: 'dir-in-default',
  params: [...sayVoice.params, { name: 'recipe', type: 'text', label: 'Рецепт', node: 'job', input: 'recipe', default: '{dir}/recipes/a.json' }],
}

/**
 * Оценка по знакам: у строк нет мегапикселей, их «размер» — число знаков. Пока своей истории нет, секунды карты на
 * знак — из описания (`estPerChar`); `estSeconds` — для шага, размер которого неизвестен, у строк он не нужен.
 */
const perChar = { ...sayVoice, id: 'per-char', estSeconds: 7, estPerChar: 0.25 }

before(async () => {
  db = await testDb()
  const base = await mkdtemp(join(tmpdir(), 'sepia-9g-'))
  foreign = join(base, 'client', 'sepia-pipelines')
  for (const p of [sayVoice, dirInDefault, perChar]) {
    await mkdir(join(foreign, p.id), { recursive: true })
    await writeFile(join(foreign, p.id, 'pipeline.json'), JSON.stringify(p))
  }
  // Программа клиента — скрипт в его папке; здесь он просто передаёт аргументы подделке.
  await writeFile(join(foreign, sayVoice.id, 'say'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
  // Папка своих задана относительным путём: `{dir}` всё равно должен стать абсолютным — программу запускает воркер из своей папки.
  config = loadConfig({
    DATA_DIR: join(base, 'data'), PIPELINES_DIR: repoPipelines, MINE_PIPELINES_DIR: relative(process.cwd(), foreign),
    SEPIA_ROOTS: join(base, 'нет-roots.json'), COMFY_URL: 'http://127.0.0.1:9',
  })
  catalog = await loadPipelines(config.pipelinesDir, config.minePipelinesDir)
  app = buildApp({ config, catalog, pool: db?.pool ?? null })
})
after(async () => { await db?.drop() })

/** Поставить прогон по HTTP, отработать его воркером здесь же и прочитать, как его видит клиент. */
async function runThrough(payload: object): Promise<RunDetail> {
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
  const res = await app.inject({ method: 'POST', url: '/runs', payload })
  assert.equal(res.statusCode, 201, res.body)
  const lease = (await claim(db!.pool, 'w', 30, { exclusive: true }))!
  assert.equal(lease.runId, res.json().id)
  await executeRun({ pool: db!.pool, config, catalog, comfy: new ComfyClient('http://127.0.0.1:9', 10) }, lease, () => true)
  return (await app.inject({ url: `/runs/${lease.runId}` })).json() as RunDetail
}

test('ШАГ 9г: пайплайн-команда из чужой папки — {dir} в argv раскрывается в абсолютный путь этой папки; {dir} вне argv — ошибка загрузки', () => {
  assert.ok(catalog.items.has('say-voice'), catalog.problems.join('\n'))
  const argv = catalog.items.get('say-voice')!.pipeline.runner!.argv
  assert.ok(isAbsolute(argv[0]!), argv[0])
  assert.equal(argv[0], join(realpathSync(foreign), 'say-voice', 'say'))
  assert.deepEqual(argv.slice(1), ['--text', '{param:text}', '--wav', '{out}/line.wav'], 'остальные подстановки — как были, их раскрывает шаг')

  assert.ok(!catalog.items.has('dir-in-default'), '{dir} в значении параметра не раскрывается и пайплайн не грузится')
  const why = catalog.problems.find((p) => p.includes('«dir-in-default»'))
  assert.ok(why, catalog.problems.join('\n'))
  assert.match(why, /params\.1\.default: «\{dir\}» — только в runner\.argv/)
})

test('голос из чужой папки идёт через очередь: программа рядом с pipeline.json запускается, две строки — два wav', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const d = await runThrough({ pipelineId: 'say-voice', params: {}, items: ['Раз.', 'Два слова.'] })
  assert.deepEqual(d.steps.map((s) => s.status), ['succeeded', 'succeeded'], d.steps.map((s) => s.error).join('; '))
  // Подделка пишет 0,1 с тишины на знак: 4 и 10 знаков → 0,4 и 1 с (длину меряет ffprobe по файлу).
  assert.deepEqual(d.steps.map((s) => s.result?.seconds), [0.4, 1])
})

test('оценка строки — по числу знаков: секунды на знак из описания × знаки строки, с округлением вверх у каждой строки', async () => {
  assert.ok(catalog.items.has('per-char'), catalog.problems.join('\n'))
  const res = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'per-char', params: {}, items: ['Раз.', 'Два слова.', 'Три слова тут.'] } })
  assert.equal(res.statusCode, 200, res.body)
  // 4, 10 и 14 знаков по 0,25 с: 1, 2,5 → 3 и 3,5 → 4 секунды карты; всего 8. По `estSeconds` было бы 7 × 3 = 21.
  assert.equal(res.json().credits, 8)
  assert.equal(res.json().basis, 'manifest')
})
