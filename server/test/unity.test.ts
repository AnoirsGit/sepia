// Шаг 10б: «съёмка сцены Unity» (docs/steps/10b-unity.md) — пайплайн-команда, которой видеокарта нужна.
// Описание пайплайна — настоящее, из репозитория; движок рядом с ним — подделка `fixtures/fake-unity.ts` (договор тот же).
// Держится здесь: съёмка ждёт общий замок карты и стоит кредитов, как любая работа на ней; из запроса приходит только
// JSON-описание; агент ставит её теми же инструментами MCP. Сам движок проверяют тесты в `unity/test`.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildApp } from '../src/app.ts'
import { attemptDir } from '../src/command.ts'
import { loadConfig } from '../src/config.ts'
import { executeRun } from '../src/execute.ts'
import { claim, finish } from '../src/lease.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { getRun } from '../src/runs.ts'
import type { Quote, Run } from '../../shared/types.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const FAKE = new URL('./fixtures/fake-unity.ts', import.meta.url).pathname
const EXAMPLES = new URL('../../unity/examples', import.meta.url).pathname
const MCP = new URL('../src/mcp-main.ts', import.meta.url).pathname

let db: TestDb | null = null
let dir: string
let vars: Record<string, string>
let catalog: Catalog
let app: ReturnType<typeof buildApp>
const scene = (over: Record<string, unknown> = {}) => JSON.stringify({ unity: 1, shot: 'Cube', ...over })

before(async () => {
  db = await testDb()
  dir = await mkdtemp(join(tmpdir(), 'sepia-unity-'))
  await cp(join(repoPipelines, 'unity'), join(dir, 'pipelines', 'unity'), { recursive: true })
  await mkdir(join(dir, 'unity', 'src'), { recursive: true })
  await cp(FAKE, join(dir, 'unity', 'src', 'cli.ts'))
  await cp(EXAMPLES, join(dir, 'unity', 'examples'), { recursive: true })
  vars = {
    DATA_DIR: join(dir, 'data'), PIPELINES_DIR: join(dir, 'pipelines'), MINE_PIPELINES_DIR: join(dir, 'нет'), SEPIA_ROOTS: join(dir, 'нет.json'), WEB_DIST: join(dir, 'нет-dist'),
    GPU_LOCK_FILE: join(dir, 'gpu.lock'), GPU_COOLDOWN_FILE: '', NVIDIA_SMI: join(dir, 'нет-smi'),
    COMFY_URL: 'http://127.0.0.1:9', COMFY_POLL_MS: '10', EXECUTOR_NAME: `съёмка-${process.pid}`, CANCEL_TIMEOUT_S: '1', SEPIA_ALLOWED_HOSTS: '127.0.0.1',
  }
  catalog = await loadPipelines(vars.PIPELINES_DIR!)
  app = buildApp({ config: loadConfig(vars), catalog, pool: db?.pool ?? null, eventsPollMs: 50 })
})
after(async () => {
  app?.server.closeAllConnections()
  await app?.close()
  await db?.drop()
})

const deps = () => ({ pool: db!.pool, config: loadConfig(vars), catalog, comfy: new ComfyClient('http://127.0.0.1:9', 10) })
const post = (url: string, params: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api${url}`, payload: { pipelineId: 'unity', params } })
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
const seen = (runId: string) => JSON.parse(readFileSync(join(attemptDir(join(dir, 'data'), runId, 1, 1), 'seen.json'), 'utf8'))

test('каталог: съёмка — команда, которой нужна карта и её память; пример берётся рядом с движком', () => {
  assert.deepEqual(catalog.problems, [])
  const p = catalog.items.get('unity')!.pipeline
  assert.deepEqual([p.kind, p.task, p.runner!.card, p.runner!.ext], ['video', 'unity', undefined, 'mp4'])
  assert.ok(p.vramGb > 0, 'без памяти карты редактор не стартует вслепую')
  assert.equal(JSON.parse(p.params.find((x) => x.name === 'scene')!.example!).shot, 'Cube')
  assert.ok(!p.runner!.argv.some((a) => a.includes('{param:')), 'описание в аргументы не идёт')
})

test('ШАГ 10б: карту держит другая программа — съёмка ждёт; потом считает под замком и стоит кредитов', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const q = (await post('/quote', { scene: scene() })).json() as Quote
  assert.ok(q.credits > 0, 'карта нужна — цена есть')
  const r = await post('/runs', { scene: scene({ frames: '0-9' }), quality: 'draft' })
  assert.equal(r.statusCode, 201, r.body)
  const run = r.json() as Run
  const other = spawn('flock', [vars.GPU_LOCK_FILE!, 'sh', '-c', 'echo взят; sleep 1'], { stdio: ['ignore', 'pipe', 'ignore'] })
  await new Promise<void>((ok) => other.stdout.once('data', () => ok()))
  const lease = await take()
  await executeRun(deps(), lease, () => true)
  await finish(db.pool, lease, { status: 'succeeded' })
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.steps[0]!.status, 'succeeded', d.steps[0]!.error ?? '')
  assert.ok(d.events.some((e) => e.type === 'step.waiting_lock'), 'ждала замок')
  assert.ok(d.steps[0]!.result!.gpuSeconds > 0)
  assert.ok(d.run.spentCredits >= 1)
  assert.match(d.steps[0]!.result!.path, /\.mp4$/)
  const got = seen(run.id)
  assert.deepEqual([got.scene, got.format, got.quality, got.lock], [JSON.parse(scene({ frames: '0-9' })), '16x9', 'draft', vars.GPU_LOCK_FILE])
})

test('из запроса — только JSON-описание: путь, ключ редактора и лишний параметр — 400 до очереди', async () => {
  for (const params of [{ scene: '/etc/passwd' }, { scene: '-executeMethod Evil' }, { scene: '[]' }, {}, { scene: scene(), project: '/srv/x' }, { scene: scene(), quality: '--keep' }]) {
    for (const url of ['/quote', '/runs']) assert.equal((await post(url, params)).statusCode, 400, `${url} ${JSON.stringify(params)}`)
  }
})

test('MCP: агент ставит съёмку прежними инструментами; причина сбоя доходит до него словами', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await app.listen({ port: 0, host: '127.0.0.1' })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const client = new Client({ name: 'sepia-test', version: '0.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MCP], env: { ...getDefaultEnvironment(), SEPIA_URL: url }, stderr: 'ignore' }))
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; structuredContent?: any; isError?: boolean }
    assert.ok(!r.isError, r.content.map((x) => x.text).join('\n'))
    return r.structuredContent
  }
  try {
    assert.equal((await call('list_tasks')).tasks.find((x: { id: string }) => x.id === 'unity').label, 'Съёмка сцены Unity')
    const spec = (await call('describe_model', { task: 'unity' })).settings.find((x: { name: string }) => x.name === 'scene')
    assert.deepEqual([spec.required, spec.json, JSON.parse(spec.example).project], [true, true, 'base'])
    const shoot = async (text: string) => {
      const { id } = (await call('start_run', { task: 'unity', settings: { scene: text, quality: 'draft' } })).runs[0]
      const lease = await take()
      const err = await executeRun(deps(), lease, () => true).then(() => null, (e: Error) => e)
      await finish(db!.pool, lease, err ? { status: 'failed', error: err.message } : { status: 'succeeded' })
      return id as string
    }
    const files = (await call('get_results', { runId: await shoot(scene()) })).files
    assert.match(files[0].item, /^fs:outputs\/.*\.mp4$/)
    const bad = await call('get_run', { runId: await shoot(scene({ shot: 'Kube' })) })
    assert.match(JSON.stringify(bad), /сцены «Kube» нет; есть: Cube/)
  } finally { await client.close() }
})
