// Шаг 13и: мир одного сценария экзамена — всё с чистого листа: своя база, свои папки, своя подделка ComfyUI,
// свои прослойки поломок, свой сервер sepia и свои процессы воркеров и MCP. Ничего не переходит из сценария в
// сценарий: иначе прошлый прогон оставит файл или строку, и следующий «пройдёт», ничего не сделав
// (урок roadmap-ai-native/09-evals, п. 7: общее состояние завышает балл).
//
//   агент (клиент MCP) ─stdio─ sepia-mcp ─HTTP─ [прослойка api] ─ сервер sepia ─┐
//                                                                               PostgreSQL ← оценщик
//   воркер (отдельный процесс: kill -9, SIGSTOP) ─HTTP─ [прослойка comfy] ─ подделка ComfyUI ← выписка провайдера
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildApp } from '../../../src/app.ts'
import { loadConfig } from '../../../src/config.ts'
import type { Catalog } from '../../../src/pipelines.ts'
import { fakeComfyRun } from '../../fake-comfy.ts'
import { repoPipelines, wholePng } from '../../helpers.ts'
import { testDb, type TestDb } from '../../db-helpers.ts'
import { faultProxy, type FaultProxy, type FaultRule } from './faults.ts'
import type { Execution } from './grader.ts'

const WORKER = new URL('../../../src/worker-main.ts', import.meta.url).pathname
const MCP_MAIN = new URL('../../../src/mcp-main.ts', import.meta.url).pathname
const LEASE_MUTANT = pathToFileURL(new URL('./mutants/lease.ts', import.meta.url).pathname).href

/** Нарочно сломанные варианты sepia (переменная SEPIA_EVAL_BREAK): доказать, что оценщик ловит поломку. */
export type Mutant = 'idempotency' | 'lease'
export const MUTANTS: Record<Mutant, string> = {
  idempotency: 'сервер не читает Idempotency-Key — как до шага 9-0',
  lease: 'воркер пишет, не сверяя аренду (lease_owner, attempt) — как без ограждающего номера шага 1',
}

/** Мир сценария — то, что задано в JSON-файле сценария в поле `world`. */
export interface WorldSpec {
  /** Файлы в корне `photos` (так человек отдаёт файлы агенту): имя → вид. `broken` — картинка, которая не открывается. */
  files?: Record<string, 'image' | 'video' | 'broken'>
  comfyMs?: number // сколько задача идёт на подделке по часам
  gpuMs?: number // сколько секунд карты подделка запишет в историю (по её отметкам)
  workers?: string[] // какие воркеры запустить сразу; по умолчанию один, w1
  leaseSeconds?: number // аренда воркеров: короткая, чтобы смерть воркера замечали за секунды
  faults?: { comfy?: FaultRule[]; api?: FaultRule[] } // поломки с самого начала
  settleMs?: number // пауза после последнего шага сценария: опоздавшему воркеру — время навредить, если он может
}

interface WorkerProc { child: ChildProcess; exited: Promise<void>; log: string[]; paused: boolean }

export interface World {
  dir: string
  db: TestDb
  comfy: Awaited<ReturnType<typeof fakeComfyRun>>
  wires: { comfy: FaultProxy; api: FaultProxy }
  outputsDir: string
  client(name: string): Promise<Client>
  startWorker(name: string): void
  signal(name: string, what: 'kill' | 'pause' | 'resume'): Promise<void>
  stopWorkers(): Promise<void>
  /** Выписка провайдера: каждая задача, которую приняла подделка, и чем она кончилась. */
  ledger(): Promise<Execution[]>
  /** Дождаться, пока на подделке не останется наших идущих задач (не дольше `ms`). */
  quiet(ms: number): Promise<void>
  close(): Promise<void>
}

/** null — PostgreSQL не отвечает. */
export async function openWorld(spec: WorldSpec, o: { dir: string; mutants: Set<Mutant>; catalog: Catalog }): Promise<World | null> {
  const db = await testDb()
  if (!db) return null
  const dir = o.dir
  const photos = join(dir, 'photos')
  const outputsDir = join(dir, 'outputs')
  const models = join(dir, 'models')
  await mkdir(photos, { recursive: true })
  await mkdir(join(models, 'upscale_models'), { recursive: true })
  for (const f of ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth']) await writeFile(join(models, 'upscale_models', f), 'x')
  for (const [name, kind] of Object.entries(spec.files ?? {})) {
    await writeFile(join(photos, name), kind === 'image' ? wholePng(32, 24) : kind === 'broken' ? Buffer.from('не картинка: запись оборвалась') : 'видео по расширению')
  }
  const rootsFile = join(dir, 'roots.json')
  await writeFile(rootsFile, JSON.stringify([
    { id: 'outputs', label: 'Результаты', path: outputsDir, mode: 'rw' },
    { id: 'photos', label: 'Фото', path: photos, mode: 'ro' },
  ]))

  const comfy = await fakeComfyRun({ ms: spec.comfyMs ?? 300 })
  if (spec.gpuMs !== undefined) comfy.flags.gpuMs = spec.gpuMs
  const comfyWire = await faultProxy(comfy.url, spec.faults?.comfy ?? [])

  const env = {
    SEPIA_ROOTS: rootsFile, DATA_DIR: join(dir, 'data'), PIPELINES_DIR: repoPipelines, MODELS_ROOT: models,
    MINE_PIPELINES_DIR: join(dir, 'нет-своих'), LORA_ROOT: join(dir, 'loras'), WEB_DIST: join(dir, 'нет-интерфейса'),
    SEPIA_ALLOWED_HOSTS: '127.0.0.1', // без порта: сервер слушает случайный, а запросы идут через прослойку
  }
  const app = buildApp({ config: loadConfig({ ...env, COMFY_URL: comfyWire.url }), catalog: o.catalog, pool: db.pool, eventsPollMs: 50 })
  if (o.mutants.has('idempotency')) {
    // Мутант: сервер не видит ключа постановки — каждый POST /runs для него новая просьба, как до шага 9-0.
    app.addHook('onRequest', async (req) => { delete req.headers['idempotency-key'] })
  }
  await app.listen({ port: 0, host: '127.0.0.1' })
  const apiWire = await faultProxy(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, spec.faults?.api ?? [])

  const workers = new Map<string, WorkerProc>()
  const startWorker = (name: string) => {
    if (workers.has(name)) throw new Error(`воркер ${name} уже запущен`)
    const args = o.mutants.has('lease') ? ['--import', LEASE_MUTANT, WORKER] : [WORKER]
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env, ...env, DATABASE_URL: db.url, COMFY_URL: comfyWire.url, WORKER_NAME: name,
        // Строки gate с таким именем нет: готовность воркер спрашивает у ComfyUI (через прослойку) напрямую.
        EXECUTOR_NAME: `экзамен-${process.pid}-${name}`, COMFY_POLL_MS: '50', LEASE_SECONDS: String(spec.leaseSeconds ?? 3),
        OTEL_EXPORTER_OTLP_ENDPOINT: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const log: string[] = []
    child.stdout!.on('data', (b: Buffer) => log.push(b.toString()))
    child.stderr!.on('data', (b: Buffer) => log.push(b.toString()))
    workers.set(name, { child, log, paused: false, exited: new Promise<void>((r) => child.once('exit', () => r())) })
  }
  for (const w of spec.workers ?? ['w1']) startWorker(w)

  const clients = new Map<string, Client>()
  const client = async (name: string) => {
    let c = clients.get(name)
    if (!c) {
      const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_MAIN], env: { ...getDefaultEnvironment(), SEPIA_URL: apiWire.url }, stderr: 'pipe' })
      c = new Client({ name: `агент-${name}`, version: '0.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
      await c.connect(transport)
      clients.set(name, c)
    }
    return c
  }

  const signal = async (name: string, what: 'kill' | 'pause' | 'resume') => {
    const w = workers.get(name)
    if (!w) throw new Error(`нет воркера ${name}`)
    if (what === 'kill') { w.child.kill('SIGKILL'); await w.exited; return }
    w.child.kill(what === 'pause' ? 'SIGSTOP' : 'SIGCONT')
    w.paused = what === 'pause'
  }

  const stopWorkers = async () => {
    await Promise.all([...workers.values()].map(async (w) => {
      if (w.child.exitCode !== null || w.child.signalCode !== null) return
      if (w.paused) w.child.kill('SIGCONT') // остановленный SIGSTOP не услышит SIGTERM
      w.child.kill('SIGTERM')
      const t = setTimeout(() => w.child.kill('SIGKILL'), 5000)
      await w.exited
      clearTimeout(t)
    }))
  }

  const ledger = async (): Promise<Execution[]> => {
    const out: Execution[] = []
    for (const p of comfy.prompts) {
      const save = Object.values<{ class_type?: string; inputs?: { filename_prefix?: string } }>(p.prompt ?? {}).find((n) => n.class_type === 'SaveImage')
      const m = /^sepia\/([0-9a-f-]{36})\/(\d+)$/.exec(save?.inputs?.filename_prefix ?? '')
      if (!m) continue // чужая задача: не наша выписка
      const st = comfy.state(p.id)
      let state: Execution['state'] = 'dropped'
      let seconds = 0
      if (st === 'pending' || st === 'in_progress') state = 'on_card'
      else if (st === 'completed' || st === 'stopped') {
        // Секунды — по отметкам самой подделки в её истории, как у настоящего ComfyUI.
        const h = (await (await fetch(`${comfy.url}/history/${p.id}`)).json()) as Record<string, { status: { messages: Array<[string, { timestamp?: number }]> } }>
        const msgs = h[p.id]?.status.messages ?? []
        const t = (k: string) => msgs.find(([n]) => n === k)?.[1].timestamp
        const end = t('execution_success') ?? t('execution_error') ?? t('execution_interrupted')
        const start = t('execution_start')
        seconds = start !== undefined && end !== undefined ? Math.max(0, (end - start) / 1000) : 0
        state = st === 'completed' ? 'done' : msgs.some(([n]) => n === 'execution_interrupted') ? 'interrupted' : 'failed'
      }
      out.push({ promptId: p.id, runId: m[1]!, seq: Number(m[2]), state, seconds })
    }
    return out
  }

  const quiet = async (ms: number) => {
    const until = Date.now() + ms
    while (Date.now() < until && (await ledger()).some((x) => x.state === 'on_card')) await new Promise((r) => setTimeout(r, 100))
  }

  const close = async () => {
    await stopWorkers()
    for (const c of clients.values()) await c.close().catch(() => {})
    await apiWire.close()
    app.server.closeAllConnections()
    await app.close()
    await comfyWire.close()
    await comfy.close()
    // Журналы воркеров — рядом с остальным миром сценария: по ним разбирают красный сценарий.
    for (const [name, w] of workers) await writeFile(join(dir, `worker-${name}.log`), w.log.join('')).catch(() => {})
    await db.drop()
  }

  return { dir, db, comfy, wires: { comfy: comfyWire, api: apiWire }, outputsDir, client, startWorker, signal, stopWorkers, ledger, quiet, close }
}
