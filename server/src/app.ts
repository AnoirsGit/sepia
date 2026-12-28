// Сборка Fastify-приложения. Отдельная функция, чтобы тесты слали запросы через app.inject без порта.
import { classesOf, listNodeInputs, validateNodes } from './nodes.ts'
import { openObjectInfo, type ObjectInfo } from './objectinfo.ts'
import { checkLoaderFits, checkModelValue, listModels, MODEL_KINDS, NO_FAMILY_KINDS } from './models.ts'
import type { ModelKind } from '../../shared/types.ts'
import { familyLabel, openFamilyStore, type FamilyStore } from './families.ts'
import { checkLoraValue, familyOfSync, listLoras, startFetch, storeLora, BadLora } from './loras.ts'
import { planZip, zipStream } from './zip.ts'
import { expandFsItems, fsBase, FsItemError, isFsItem, parseFsItem, stampParams, type FsMeta } from './fsitems.ts'
import { listDir, makeDir, thumbFor, THUMB_SIZES } from './browse.ts'
import { addFavourite, deleteFavourite, listPlaces } from './places.ts'
import { IDEMPOTENCY_HEADER, parseKey, requestHash } from './idempotency.ts'
import { createRunOnce, findByKey, getRun, hideRun, isResult, listRuns, recentRuns, approveRun, requestCancel, resultsFor, starStep } from './runs.ts'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { COMFY_ROOT, comfyMeta, comfyPage, parseCursor } from './comfyfeed.ts'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { ApiError, CommandsInfo, NewRun, Quote, OutputPlan, PipelineParam, Run } from '../../shared/types.ts'
import type { Config } from './config.ts'
import { eachIsText, type Catalog } from './pipelines.ts'
import { isSoundOrText } from './media.ts'
import { buildTasks, diskKinds, needsCard } from '../../shared/tasks.ts'
import { sendFile } from './files.ts'
import { GuardError, readablePath, resolveIn, takenIn } from './guard.ts'
import { publicRoots, type Root } from './roots.ts'
import { fromBrowser, fromThisPc, hostAllowed } from './hosts.ts'
import { gpuStatus } from './comfy.ts'
import { clockOf, executorView, readRow, setDesired, setHold, viewOf } from './executor.ts'
import type { LiveHub } from './live.ts'
import { eventCursor, runExists, streamRunEvents, type EventBell } from './eventstream.ts'
import { ping, schemaReady, workerOnline } from './db.ts'
import { planOutputs } from './naming.ts'
import { validateParams } from './quote.ts'
import { COMMAND_ID, parseCommand, runnableOf } from './profiles.ts'
import { attemptDir, readLogChunk } from './command.ts'
import { readDuty } from './duty.ts'
import { quoteRun, runHash } from './estimate.ts'
import { journal } from './journal.ts'
import { context, propagation, SpanKind } from '@opentelemetry/api'
import { inSpan, markError } from './telemetry.ts'
import { BadUpload, mediaKindOf, readOriginal, storeUpload } from './uploads.ts'

export const VERSION = '0.0.0'

export interface Deps {
  fetchFn?: typeof fetch // скачивание LoRA; тесты подставляют свою
  civitaiToken?: string
  config: Config
  catalog: Catalog
  pool: pg.Pool | null // null — базу не подключали (тесты)
  info?: ObjectInfo // типы входов нод от ComfyUI с кэшем в data/; тесты подставляют свой
  families?: FamilyStore // ручной выбор семейства; без него — файл из config.familiesFile
  live?: LiveHub // проценты задач ComfyUI из NOTIFY gate; без него /comfy/live молчит, а в очереди нет процентов
  bell?: EventBell // звонок «у прогона новое событие» (NOTIFY); без него поток событий живёт на одном опросе
  eventsPollMs?: number // как часто поток событий заглядывает в базу сам, по умолчанию раз в 2 секунды
}

function fail(reply: FastifyReply, status: number, error: string, message: string, stage?: number) {
  const body: ApiError = stage === undefined ? { error, message } : { error, message, stage }
  return reply.code(status).send(body)
}

/** Подпапки корня результатов до заданной глубины: `клиент`, `клиент/баннеры`. Скрытые пропускаем. */
async function listDirs(root: string, depth: number, prefix = ''): Promise<string[]> {
  let entries
  try {
    entries = await readdir((await resolveIn(root, prefix, 'read')).real, { withFileTypes: true })
  } catch {
    return [] // корня ещё нет или путь не прошёл guard — папок тоже
  }
  const out: string[] = []
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    out.push(rel)
    if (depth > 1) out.push(...(await listDirs(root, depth - 1, rel)))
  }
  return out.sort((a, b) => a.localeCompare(b, 'ru'))
}

export function buildApp(deps: Deps): FastifyInstance {
  const { config, catalog, pool } = deps
  const info = deps.info ?? openObjectInfo(join(config.dataDir, 'object-info'))
  const families = deps.families ?? openFamilyStore(config.familiesFile)
  /** Семейства, которые объявили загруженные пайплайны: ими ограничен ручной выбор. */
  const knownFamilies = () => [...new Set([...catalog.items.values()].flatMap((x) => [x.pipeline.lora?.family, ...x.pipeline.params.map((q) => q.family)]).filter((f): f is string => !!f))].sort()
  const app = Fastify({ logger: false })

  // Host вне списка — 403: иначе чужая страница достучится до API через DNS rebinding (докум.: docs/remote.md).
  // Тесты: app.inject шлёт Host localhost:80 — их скрипт `npm test` разрешает через SEPIA_ALLOWED_HOSTS.
  const extraHosts = [...config.allowedHosts, ...(process.env.SEPIA_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean)]
  app.addHook('onRequest', async (req, reply) => {
    if (hostAllowed(req.headers.host, { port: config.port, hosts: config.hosts, extra: extraHosts })) return
    return fail(reply, 403, 'host_not_allowed', 'Это имя хоста не разрешено: откройте sepia по адресу из настроек или добавьте имя в SEPIA_ALLOWED_HOSTS')
  })

  // Тело запроса, кроме JSON, не читаем в память: хендлер получает сам поток и решает, куда его лить.
  // Поэтому видео на гигабайты не раздувают сервер. Лимиты считает uploads.ts.
  app.addContentTypeParser('*', (_req, payload, done) => done(null, payload))

  // Собранный интерфейс: если web/dist/index.html есть, сервер отдаёт его с корня.
  const webIndex = join(config.webDist, 'index.html')
  const webReady = existsSync(webIndex)

  /** Отдать файл из собранного интерфейса; путь не должен выйти из папки dist. */
  async function sendWeb(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const path = decodeURIComponent(req.url.split('?')[0]!)
    if (path !== '/') {
      try {
        if (await sendFile(req, reply, await readablePath(config.webDist, path.slice(1)))) return true
      } catch (e) {
        if (!(e instanceof GuardError)) throw e // нет файла или путь не прошёл guard — отдаём страницу интерфейса
      }
    }
    return sendFile(req, reply, webIndex)
  }
  const isApiPath = (url: string) => url === '/api' || url.startsWith('/api/') || url.startsWith('/files/')

  if (webReady) {
    // Браузерный переход (Accept: text/html) на /pipelines или /runs/abc — это страница интерфейса, а не API:
    // без этого перезагрузка страницы показала бы JSON. Запросы приложения идут под /api.
    app.addHook('onRequest', async (req, reply) => {
      if (req.method === 'GET' && !isApiPath(req.url) && (req.headers.accept ?? '').includes('text/html')) {
        if (await sendWeb(req, reply)) return reply
      }
    })
  }

  app.setNotFoundHandler(async (req, reply) => {
    if (webReady && req.method === 'GET' && !isApiPath(req.url)) {
      if (await sendWeb(req, reply)) return reply
    }
    return fail(reply, 404, 'not_found', `Нет такого адреса: ${req.method} ${req.url.split('?')[0]}`)
  })
  app.setErrorHandler((err: any, _req, reply) => {
    if (err.statusCode && err.statusCode < 500) return fail(reply, err.statusCode === 404 ? 404 : 400, 'bad_params', 'Запрос не разобран: ' + err.message)
    return fail(reply, 500, 'internal', 'Внутренняя ошибка сервера.')
  })

  /** Корень результатов для показа: путь в домашней папке пишем через `~`. */
  const shownRoot = (path = config.outputRoot) => {
    const rel = relative(homedir(), path) // только для показа; границу доступа держит guard.ts
    return rel === '' ? '~' : rel.startsWith('..') || rel.startsWith('/') ? path : `~/${rel}`
  }
  /** Корень записи из save.root (по умолчанию outputs); проверен в checkRun, поэтому здесь он есть и он rw. */
  const saveRoot = (req: NewRun): Root => config.roots.find((r) => r.id === (req.save?.root ?? 'outputs'))!

  /** Общая проверка тела для /quote и /outputs/plan: пайплайн, params, items, vary, save. Ответ-ошибка уже отправлен, если вернулся null. */
  function checkRun(body: NewRun, reply: FastifyReply) {
    if (!body || typeof body !== 'object' || typeof body.pipelineId !== 'string') {
      fail(reply, 400, 'bad_params', 'Нужно тело JSON с полем pipelineId.')
      return null
    }
    const found = catalog.items.get(body.pipelineId)
    if (!found) {
      fail(reply, 404, 'not_found', `Нет пайплайна «${body.pipelineId}».`)
      return null
    }
    const bad = (m: string) => { fail(reply, 400, 'bad_params', m); return null }
    if (body.params !== undefined && (typeof body.params !== 'object' || body.params === null || Array.isArray(body.params))) return bad('params должен быть объектом.')
    if (body.items !== undefined && !Array.isArray(body.items)) return bad('items должен быть списком.')
    if (body.vary !== undefined && (typeof body.vary !== 'object' || body.vary === null || typeof body.vary.param !== 'string' || !Array.isArray(body.vary.values))) {
      return bad('vary должен быть вида { param, values: [...] }.')
    }
    // Файл модели: есть на диске, семейство подходит, и загрузчик ноды его возьмёт (список ComfyUI или расширение).
    const classOf = (spec: PipelineParam) => Object.values(found.workflow).find((n) => n._meta?.title === spec.node)?.class_type
    const errors = validateParams(found.pipeline, body, {
      roots: config.roots,
      loraFamily: (n) => familyOfSync(config.loraRoot, n, families),
      // Апскейлеры и модели SeedVR2 грузчик берёт из той же папки, что мы листаем; кэш object_info отстал бы от диска и отверг свежий файл.
      models: (spec, v, label) => checkModelValue(config.modelsRoot, families, spec, v, label) ?? (spec.kind && NO_FAMILY_KINDS.includes(spec.kind) ? null : checkLoaderFits(info, classOf(spec), spec.input, v, label)),
      loras: (spec, v, label) => checkLoraValue(config.loraRoot, families, spec, v, label),
    })
    errors.push(...validateNodes(found, body.nodes, info))
    return errors.length ? bad(errors.join('; ') + '.') : found
  }

  /**
   * checkRun + входы с этого ПК: папки в items разворачиваются в файлы (до проверки числа шагов), у каждого файла
   * записывается размер и время правки. Ответ-ошибка уже отправлен, если вернулся null.
   */
  async function prep(body: NewRun, reply: FastifyReply): Promise<{ found: NonNullable<ReturnType<typeof checkRun>>; req: NewRun; meta: FsMeta } | null> {
    let req = body
    let meta: FsMeta = {}
    try {
      // Строки текста (шаг 9б) — не файлы: строка «fs:…» остаётся строкой, а не раскрывается в файлы с диска.
      const lines = body && typeof body === 'object' && typeof body.pipelineId === 'string' && eachIsText(catalog.items.get(body.pipelineId)?.pipeline)
      if (body && typeof body === 'object' && Array.isArray(body.items) && !lines && body.items.some(isFsItem)) {
        const x = await expandFsItems(config.roots, body.items)
        req = { ...body, items: x.items }
        meta = x.meta
      }
      const found = checkRun(req, reply)
      if (!found) return null
      const fileSpecs = found.pipeline.params.filter((p) => p.type === 'image' || p.type === 'video')
      const files = fileSpecs.map((p) => req.params?.[p.name]).filter(isFsItem)
      if (files.length) await stampParams(config.roots, files, meta)
      // Пустое имя файла не бывает верным ни в оценке, ни в прогоне (05.12: так в очередь попали два прогона без файла).
      if (fileSpecs.some((p) => p.name === found.pipeline.each?.param) && (req.items ?? []).some((v) => v === '')) {
        fail(reply, 400, 'bad_params', 'В items пустое имя файла.')
        return null
      }
      return { found, req, meta }
    } catch (e) {
      if (e instanceof FsItemError) { fail(reply, 400, 'bad_params', e.message); return null }
      throw e
    }
  }

  /**
   * Первое загруженное имя из запроса, которого нет в uploads, или null. Зовётся только при создании прогона (05.12):
   * без неё прогон вставал в очередь и падал на шаге как input_changed — «Файла нет», хотя отказать можно было сразу.
   * Оценка (/quote) файлов не требует: это цена «что если», карта по ней не тратится. Путь — через guard, как у воркера.
   */
  async function missingUpload(found: NonNullable<ReturnType<typeof checkRun>>, req: NewRun): Promise<string | null> {
    const fileSpecs = found.pipeline.params.filter((p) => p.type === 'image' || p.type === 'video')
    const eachIsFile = fileSpecs.some((p) => p.name === found.pipeline.each?.param)
    const names = [
      ...(eachIsFile ? req.items ?? [] : []),
      ...fileSpecs.map((p) => req.params?.[p.name]),
    ].filter((v): v is string => typeof v === 'string' && v !== '' && !isFsItem(v))
    for (const name of new Set(names)) {
      try {
        await readablePath(join(config.dataDir, 'uploads'), name)
      } catch (e) {
        if (!(e instanceof GuardError)) throw e
        return name
      }
    }
    return null
  }

  /** Отказ guard → ответ. Выход за корень и «нет файла» — один и тот же 404: не подсказываем, что снаружи что-то есть. */
  function guardFail(reply: FastifyReply, e: unknown) {
    if (!(e instanceof GuardError)) throw e
    if (e.code === 'bad_path' || e.code === 'excluded') return fail(reply, 400, 'bad_params', e.message)
    if (e.code === 'exists') return fail(reply, 409, 'exists', e.message)
    return fail(reply, 404, 'not_found', 'Папки или файла нет.')
  }
  const rootById = (id: unknown): Root | null => (typeof id === 'string' ? config.roots.find((r) => r.id === id) ?? null : null)

  // Все адреса контракта — в одном плагине, подключённом дважды: на корне и под /api (один порт, docs/contract.md).
  async function routes(r: FastifyInstance) {
    // Живость: процесс отвечает. От базы не зависит — иначе Kubernetes перезапускал бы сервер из-за базы.
    r.get('/health', async () => ({ ok: true as const, version: VERSION, db: pool && (await ping(pool)) ? 'up' : 'down' }))

    // Готовность: база отвечает и схема на месте. Без этого прогоны не создать — 503, и трафик сюда не идёт.
    r.get('/ready', async (_req, reply) => {
      if (pool && (await schemaReady(pool))) return { ready: true as const }
      return fail(reply, 503, 'not_ready', 'База не отвечает или схема ещё не применена — сервер повторяет попытки сам.')
    })

    r.get('/gpu', async () => gpuStatus(config.comfyUrl))

    // Исполнитель (шаг 3). Сервер ComfyUI не зовёт и не запускает: он читает строку, которую пишет sepia-gate,
    // и пишет в неё только желание владельца (`desired`, `hold_until`) — gate исполняет его на своём круге.
    const viewNow = async () => (pool ? executorView(pool, config.executorName, Date.now(), config.gate.staleMs) : viewOf(null, config.executorName, Date.now(), config.gate.staleMs))
    const exposed = ({ gate: _g, queue: _q, queueAt: _a, ...ex }: Awaited<ReturnType<typeof viewNow>>) => ex
    const execNeedsDb = (reply: FastifyReply) => fail(reply, 503, 'not_ready', 'База не подключена: состояние исполнителя хранится в ней.')

    r.get('/executor', async () => exposed(await viewNow()))

    r.post<{ Body: { desired?: unknown } }>('/executor/desired', async (req, reply) => {
      const d = req.body?.desired
      if (d !== 'up' && d !== 'auto') return fail(reply, 400, 'bad_params', 'desired — «up» (запустить) или «auto» (автоматика, снять паузу).')
      if (!pool) return execNeedsDb(reply)
      // «Запустить» паузу не снимает: «играю до …» — слово владельца, снять её можно только явно (hold {until:null}).
      if (d === 'up') {
        const row = await readRow(pool, config.executorName)
        const until = row?.desired === 'hold' ? row.hold_until?.getTime() ?? 0 : 0
        if (until > Date.now()) return fail(reply, 409, 'on_hold', `пауза до ${clockOf(until)} — сначала сними паузу`)
      }
      await setDesired(pool, config.executorName, d)
      return exposed(await viewNow())
    })

    r.post<{ Body: { until?: unknown } }>('/executor/hold', async (req, reply) => {
      const until = req.body?.until
      if (until !== null && typeof until !== 'string') return fail(reply, 400, 'bad_params', 'until — время конца паузы (ISO) или null, чтобы снять паузу.')
      let at: Date | null = null
      if (typeof until === 'string') {
        at = new Date(until)
        if (Number.isNaN(at.getTime())) return fail(reply, 400, 'bad_params', 'until не похоже на время.')
        if (at.getTime() <= Date.now()) return fail(reply, 400, 'bad_params', 'Время конца паузы уже прошло.')
        if (at.getTime() > Date.now() + 7 * 24 * 3600_000) return fail(reply, 400, 'bad_params', 'Пауза — не дольше недели.')
      }
      if (!pool) return execNeedsDb(reply)
      await setHold(pool, config.executorName, at)
      return exposed(await viewNow())
    })

    // Снимок очереди ComfyUI, который сделал gate: идущая и ждущие, у каждой — наша или чужая. Проценты — только нашим:
    // ComfyUI шлёт их лишь тому, кто поставил задачу.
    r.get('/comfy/queue', async () => {
      const v = await viewNow()
      const running = v.queue.filter((j) => j.status === 'running').map((j) => {
        const p = j.source === 'sepia' ? deps.live?.progressOf(j.id) : null
        return p ? { ...j, progress: p } : j
      })
      return { state: v.state, at: v.queueAt, running, pending: v.queue.filter((j) => j.status === 'pending') }
    })

    // Живой поток процентов (SSE). Событие `progress`: { id, value, max, percent }; `done`: { id, ok }.
    r.get('/comfy/live', (req, reply) => {
      reply.hijack()
      const res = reply.raw
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
      res.write(': sepia\n\n')
      const hub = deps.live
      const send = (m: import('./gate.ts').LiveMsg) => {
        if (m.t === 'progress') res.write(`event: progress\ndata: ${JSON.stringify({ id: m.id, value: m.v, max: m.m, percent: Math.max(0, Math.min(100, Math.round((m.v / m.m) * 100))) })}\n\n`)
        else if (m.t === 'done') res.write(`event: done\ndata: ${JSON.stringify({ id: m.id, ok: m.ok })}\n\n`)
      }
      hub?.on('msg', send)
      const beat = setInterval(() => res.write(': жив\n\n'), 15_000)
      req.raw.on('close', () => { clearInterval(beat); hub?.off('msg', send) })
    })

    // Быстрые сверху: первым идёт то, что запускают чаще и что дешевле по времени карты (апскейл).
    const ordered = () => [...catalog.items.values()].map((x) => x.pipeline).sort((p, q) => p.estSeconds - q.estSeconds || p.id.localeCompare(q.id))
    r.get('/pipelines', async () => ordered())

    // Каталог «задача × модель» (шаг 6в): та же функция, что у формы и у агента. Файлы с диска читаются на каждый
    // запрос — скачал апскейлер, и он уже строка в «Модели».
    r.get('/tasks', async () => {
      const pipelines = ordered()
      const disk = Object.fromEntries(diskKinds(pipelines).map((k) => [k, listModels(config.modelsRoot, k, families)]))
      return buildTasks(pipelines, disk).tasks
    })

    r.get<{ Params: { id: string }; Querystring: { all?: string } }>('/pipelines/:id/nodes', async (req, reply) => {
      const found = catalog.items.get(req.params.id)
      if (!found) return fail(reply, 404, 'not_found', `Нет пайплайна «${req.params.id}».`)
      await info.refresh(config.comfyUrl, classesOf(found)).catch(() => false) // ComfyUI выключен — остаётся кэш
      return listNodeInputs(found, info, req.query.all === '1')
    })

    r.get<{ Params: { id: string } }>('/pipelines/:id', async (req, reply) => {
      const found = catalog.items.get(req.params.id)
      if (!found) return fail(reply, 404, 'not_found', `Нет пайплайна «${req.params.id}».`)
      return found.pipeline
    })

    r.post<{ Querystring: { name?: string } }>('/uploads', async (req, reply) => {
      const name = req.query.name
      if (!name) return fail(reply, 400, 'bad_params', 'Укажите имя файла: POST /uploads?name=<имя файла>.')
      try {
        return await storeUpload(config.dataDir, name, req.raw)
      } catch (e) {
        if (e instanceof BadUpload) {
          reply.header('connection', 'close') // остаток тела не дочитываем
          return fail(reply, 400, 'bad_params', e.message)
        }
        throw e
      }
    })

    // Отдача файлов: каждая часть пути — только из безопасных символов, поэтому выйти из папки нельзя.
    // Результаты лежат во вложенных папках (`клиент/баннеры/cat.png`), загрузки — плоско.
    async function serve(req: FastifyRequest, reply: FastifyReply, root: string, rel: string, safeChars: RegExp) {
      // Любой отказ guard (нет файла, «..», симлинк наружу, скрытое) — один и тот же 404: не подсказываем, что снаружи что-то есть.
      if (rel.split('/').every((p) => safeChars.test(p))) {
        try {
          if (await sendFile(req, reply, await readablePath(root, rel))) return reply
        } catch (e) {
          if (!(e instanceof GuardError)) throw e
        }
      }
      return fail(reply, 404, 'not_found', 'Файла нет.')
    }
    r.get<{ Params: { name: string } }>('/files/uploads/:name', (req, reply) =>
      serve(req, reply, join(config.dataDir, 'uploads'), req.params.name, /^[A-Za-z0-9._-]+$/))
    r.get<{ Params: { '*': string } }>('/files/outputs/*', (req, reply) =>
      serve(req, reply, config.outputRoot, req.params['*'], /^[^\\\u0000-\u001f\u007f]+$/u))

    // Корни, о которых знает sepia: id, подпись, режим. Абсолютных путей по API нет.
    r.get('/fs/roots', async () => publicRoots(config.roots))

    r.get('/outputs/dirs', async () => ({ root: shownRoot(), dirs: await listDirs(config.outputRoot, 3) }))

    r.post<{ Body: NewRun }>('/outputs/plan', async (req, reply) => {
      const p = await prep(req.body, reply)
      if (!p) return reply
      // Исходные имена загрузок — из записей рядом с файлами; заранее, чтобы сам расчёт остался чистым.
      const originals = new Map<string, string>()
      for (const it of p.req.items ?? []) if (typeof it === 'string') originals.set(it, isFsItem(it) ? fsBase(it) : (await readOriginal(config.dataDir, it)) ?? it)
      const root = saveRoot(p.req)
      const plan: OutputPlan = planOutputs({
        pipeline: p.found.pipeline,
        req: p.req,
        originalOf: (n) => originals.get(n),
        taken: (path) => takenIn(root.path, path),
        now: new Date(),
        root: shownRoot(root.path),
        rootId: root.id,
      })
      return plan
    })

    // ── Проводник (шаг 1д): всё через guard.ts, корни — только из roots.json ──
    r.get<{ Querystring: { root?: string; path?: string; sort?: string } }>('/fs/list', async (req, reply) => {
      const root = rootById(req.query.root)
      if (!root) return fail(reply, 404, 'not_found', `Нет корня «${req.query.root ?? ''}».`)
      try {
        return await listDir(root, req.query.path ?? '', req.query.sort === 'new' ? 'new' : 'name')
      } catch (e) {
        return guardFail(reply, e)
      }
    })

    r.post<{ Body: { root?: unknown; path?: unknown } }>('/fs/mkdir', async (req, reply) => {
      const b = req.body
      if (!b || typeof b.path !== 'string') return fail(reply, 400, 'bad_params', 'Нужно тело { root, path }.')
      const root = rootById(b.root)
      if (!root) return fail(reply, 404, 'not_found', `Нет корня «${String(b.root)}».`)
      if (root.mode !== 'rw') return fail(reply, 403, 'read_only', `Корень «${root.id}» только для чтения: папку тут не создать.`)
      try {
        await makeDir(root, b.path)
        return reply.code(201).send({ root: root.id, path: b.path })
      } catch (e) {
        return guardFail(reply, e)
      }
    })

    // Превью и сам файл: только медиа из белого списка, только внутри корня.
    r.get<{ Querystring: { root?: string; path?: string; size?: string } }>('/fs/thumb', async (req, reply) => {
      const root = rootById(req.query.root)
      if (!root || !req.query.path) return fail(reply, 404, 'not_found', 'Файла нет.')
      const size = Number(req.query.size ?? 160)
      if (!(THUMB_SIZES as readonly number[]).includes(size)) return fail(reply, 400, 'bad_params', `size — одно из: ${THUMB_SIZES.join(', ')}.`)
      try {
        const out = await thumbFor(root, req.query.path, join(config.dataDir, 'thumbs'), size as (typeof THUMB_SIZES)[number])
        reply.header('cache-control', 'private, max-age=60')
        if (await sendFile(req, reply, out)) return reply
        return fail(reply, 404, 'not_found', 'Превью нет.')
      } catch (e) {
        if (e instanceof GuardError) return guardFail(reply, e)
        return fail(reply, 404, 'not_found', 'Превью не получилось (файл не открывается как картинка или видео).')
      }
    })

    r.get<{ Querystring: { root?: string; path?: string } }>('/fs/file', async (req, reply) => {
      const root = rootById(req.query.root)
      const rel = req.query.path
      // Картинки и видео — и входы, и результаты; звук и текст — только результаты команды (шаг 9б), лёгшие в свой корень:
      // остальные .json и .md в папках владельца — не медиа, и очередь их наружу не отдаёт.
      if (!root || !rel || !(mediaKindOf(rel) || (isSoundOrText(rel) && pool && (await isResult(pool, root.id, rel).catch(() => false))))) return fail(reply, 404, 'not_found', 'Файла нет.')
      try {
        if (await sendFile(req, reply, await readablePath(root.path, rel))) return reply
        return fail(reply, 404, 'not_found', 'Файла нет.')
      } catch (e) {
        return guardFail(reply, e)
      }
    })

    // Места: корни, избранное (таблица places), недавние папки (из прошлых прогонов).
    r.get('/fs/places', async () => listPlaces(pool, config.roots))

    // Результаты ComfyUI (дизайн 02.12, п. 7): файлы корня `comfy` пачками; свои папки sepia* не показываются.
    r.get<{ Querystring: { limit?: string; before?: string } }>('/comfy/results', async (req, reply) => {
      const root = rootById(COMFY_ROOT)
      if (!root) return { available: false, batches: [], next: null }
      const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit ?? 60)) || 60))
      const before = req.query.before === undefined ? null : parseCursor(req.query.before)
      if (req.query.before !== undefined && !before) return fail(reply, 400, 'bad_params', 'before — курсор из прошлой страницы (поле next).')
      return comfyPage(root, limit, before)
    })

    // «Что внутри»: только модель, LoRA, сид и шаги. Остальное из графа наружу не идёт (в нём бывают токены).
    r.get<{ Querystring: { item?: string } }>('/comfy/results/meta', async (req, reply) => {
      const root = rootById(COMFY_ROOT)
      if (!root || !req.query.item || !isFsItem(req.query.item)) return fail(reply, 404, 'not_found', 'Файла нет.')
      try {
        const { root: rid, path } = parseFsItem(req.query.item)
        if (rid !== COMFY_ROOT) return fail(reply, 400, 'bad_params', 'Это не файл из ComfyUI.')
        return await comfyMeta(root, path)
      } catch (e) {
        if (e instanceof FsItemError) return fail(reply, 400, 'bad_params', e.message)
        return guardFail(reply, e)
      }
    })

    r.post<{ Body: { root?: unknown; path?: unknown; label?: unknown } }>('/fs/places', async (req, reply) => {
      if (!pool) return fail(reply, 503, 'not_ready', 'База не подключена.')
      const b = req.body
      if (!b || typeof b.path !== 'string' || (b.label !== undefined && typeof b.label !== 'string')) return fail(reply, 400, 'bad_params', 'Нужно тело { root, path, label? }.')
      const root = rootById(b.root)
      if (!root) return fail(reply, 404, 'not_found', `Нет корня «${String(b.root)}».`)
      try {
        return reply.code(201).send(await addFavourite(pool, root, b.path, b.label as string | undefined))
      } catch (e) {
        return guardFail(reply, e)
      }
    })

    r.delete<{ Params: { id: string } }>('/fs/places/:id', async (req, reply) => {
      if (!pool) return fail(reply, 503, 'not_ready', 'База не подключена.')
      return (await deleteFavourite(pool, req.params.id)) ? reply.code(204).send() : fail(reply, 404, 'not_found', 'Нет такого места.')
    })

    // Прогоны (шаг 1). Без базы их негде хранить — 503, а не падение.
    const needDb = (reply: FastifyReply) => (pool ? null : fail(reply, 503, 'not_ready', 'База не подключена.'))

    /** Имена загрузок («cafe.png» вместо uuid) — во все прогоны, которые отдаёт API. */
    async function withNames<T extends Run>(runs: T[]): Promise<T[]> {
      for (const run of runs) {
        if (eachIsText(catalog.items.get(run.pipelineId)?.pipeline)) continue // строки текста (шаг 9б) — сами себе имя
        for (const it of run.items) if (typeof it === 'string') run.itemNames[it] = isFsItem(it) ? fsBase(it) : (await readOriginal(config.dataDir, it)) ?? it
      }
      return runs
    }

    /**
     * Ответ на повтор постановки (шаг 9-0). Тот же ключ и то же тело — 200 и прогон как он есть сейчас (не снимок
     * первого ответа: состояние прогона клиенту полезнее, а второго `run.queued` не будет). Тот же ключ, другое тело —
     * 422: клиент взял старый ключ для новой просьбы; молча отдать старый прогон значило бы потерять новую.
     */
    async function replay(reply: FastifyReply, runKey: { key: string; hash: string }, prior: { id: string; hash: string }) {
      if (prior.hash !== runKey.hash) {
        return fail(reply, 422, 'idempotency_mismatch', `Ключ «${runKey.key}» уже поставил прогон ${prior.id} с другим телом запроса. Новая просьба — новый ключ.`)
      }
      return reply.code(200).send((await withNames([(await getRun(pool!, prior.id))!.run]))[0])
    }

    // Шаг 8: спан запроса — по конвенциям HTTP-сервера (`{метод} {маршрут}`, SERVER). Прислал зовущий (агент, скрипт)
    // заголовок `traceparent` — спан продолжает его трассу. Спан есть только у постановки: остальное — чтение, его
    // время здесь не интересно, а автоинструментирование Fastify — ещё пакет.
    r.post<{ Body: NewRun }>('/runs', (req, reply) => {
      const route = req.routeOptions.url ?? '/runs'
      return inSpan(`POST ${route}`, { 'http.request.method': 'POST', 'http.route': route }, async (span) => {
        const out = await (async () => {
          if (needDb(reply)) return reply
          // Шаг 9-0: ключ постановки. Повтор узнаём до проверок: прогон уже стоит, а файлы с тех пор могли убрать —
          // клиенту, у которого потерялся ответ, нужен его прогон, а не 400 на запрос, который уже исполнен.
          const parsed = parseKey(req.headers[IDEMPOTENCY_HEADER])
          if ('error' in parsed) return fail(reply, 400, 'bad_params', parsed.error)
          const runKey = parsed.key === null ? undefined : { key: parsed.key, hash: requestHash(req.body) }
          if (runKey) {
            const prior = await findByKey(pool!, runKey.key)
            if (prior) return replay(reply, runKey, prior)
          }
          const p = await prep(req.body, reply)
          if (!p) return reply
          const gone = await missingUpload(p.found, p.req)
          if (gone !== null) return fail(reply, 400, 'bad_params', `Файла «${gone}» нет среди загруженных — загрузите его снова.`)
          // Оценка считается при создании (шаг 5): выше лимита — прогон встаёт ждать согласия, а не в очередь.
          const quote = await inSpan('sepia.run.quote', { 'sepia.pipeline.id': p.found.pipeline.id }, async (q) => {
            const got = await quoteRun(pool, config, p.found, p.req, p.meta)
            q.setAttributes({ 'sepia.quote.credits': got.credits, 'sepia.quote.basis': got.basis })
            return got
          })
          const run = await createRunOnce(pool!, p.found.pipeline, p.req, config.defaultBudget, p.meta, quote, runKey)
          // null — параллельный запрос с тем же ключом успел первым (его INSERT закоммичен): отвечаем его прогоном.
          if (!run) return replay(reply, runKey!, (await findByKey(pool!, runKey!.key))!)
          return reply.code(201).send((await withNames([run]))[0])
        })()
        span.setAttribute('http.response.status_code', reply.statusCode)
        if (reply.statusCode >= 500) markError(span, String(reply.statusCode)) // 4xx — ошибка зовущего, не сервера (конвенции HTTP)
        return out
      }, { kind: SpanKind.SERVER, parent: propagation.extract(context.active(), req.headers) })
    })

    // ——— Команда от клиента (шаг 9д): только программам этого ПК. Что можно запускать — профили (profiles.ts). ———
    const localOnly = (req: FastifyRequest, reply: FastifyReply, browser: boolean): boolean => {
      if (fromThisPc(req.socket.remoteAddress ?? req.ip, req.headers) && (browser || !fromBrowser(req.headers))) return false
      fail(reply, 403, 'local_only', 'Команды — только для программ этого компьютера: не из сети, не через прокси и не из браузера.')
      return true
    }

    r.get('/commands', async (req, reply) => {
      if (localOnly(req, reply, true)) return reply
      const up = !!pool && (await ping(pool))
      const worker = up && (await workerOnline(pool!))
      const view = up ? viewOf(await readRow(pool!, config.executorName), config.executorName, Date.now(), config.gate.staleMs) : null
      const reason = !config.commands.length ? 'профили команд не заданы (~/.config/sepia/commands.json)' : !up ? 'база не отвечает' : !worker ? 'воркер не запущен' : null
      return {
        ready: reason === null, reason, worker, gate: view?.gate ?? 'absent', holdUntil: view?.holdUntil ?? null,
        lock: config.gpuLockFile, duty: config.gpuDuty && readDuty(config.gpuDuty.settings), profiles: config.commands,
      } satisfies CommandsInfo
    })

    r.post('/commands', async (req, reply) => {
      if (localOnly(req, reply, false)) return reply
      if (!config.commands.length) return fail(reply, 403, 'commands_off', 'Команды выключены: владелец не задал профили (~/.config/sepia/commands.json).')
      if (needDb(reply)) return reply
      const key = parseKey(req.headers[IDEMPOTENCY_HEADER])
      if ('error' in key) return fail(reply, 400, 'bad_params', key.error)
      // Отпечаток — с именем адреса: тот же ключ у POST /runs и здесь — разные просьбы, даже если тела вдруг совпали.
      const runKey = key.key === null ? undefined : { key: key.key, hash: requestHash({ command: req.body }) }
      const prior = runKey && (await findByKey(pool!, runKey.key))
      if (prior) return replay(reply, runKey!, prior)
      const got = parseCommand(config.commands, req.body)
      if ('error' in got) return fail(reply, got.error === 'bad_params' ? 400 : 403, got.error, got.message)
      const lp = runnableOf(catalog, { pipeline: COMMAND_ID, command: got.spec })!
      const ask: NewRun = { pipelineId: COMMAND_ID, params: {}, items: [], ...(got.budgetCredits === undefined ? {} : { budgetCredits: got.budgetCredits }) }
      const quote = await quoteRun(pool, config, lp, ask)
      const run = await createRunOnce(pool!, lp.pipeline, ask, config.defaultBudget, undefined, quote, runKey, got.spec)
      if (!run) return replay(reply, runKey!, (await findByKey(pool!, runKey!.key))!)
      return reply.code(201).send(run)
    })

    // Вывод программы последней попытки. Клиент называет попытку, которую читал: началась новая — отдаём её с начала.
    r.get<{ Params: { id: string; seq: string }; Querystring: { attempt?: string; from?: string } }>('/runs/:id/steps/:seq/log', async (req, reply) => {
      if (localOnly(req, reply, true)) return reply
      if (needDb(reply)) return reply
      const { attempt, from } = req.query
      if ([attempt, from].some((x) => x !== undefined && !/^\d{1,15}$/.test(x))) return fail(reply, 400, 'bad_params', 'attempt и from — целые числа от нуля.')
      const { rows } = /^[0-9a-f-]{36}$/.test(req.params.id) && /^\d{1,6}$/.test(req.params.seq)
        ? await pool!.query<{ submissions: number }>('SELECT submissions FROM steps WHERE run_id = $1 AND seq = $2', [req.params.id, Number(req.params.seq)]) : { rows: [] }
      const n = rows[0]?.submissions ?? 0
      const chunk = n > 0 ? await readLogChunk(attemptDir(config.dataDir, req.params.id, Number(req.params.seq), n), attempt === undefined || Number(attempt) === n ? Number(from ?? 0) : 0) : null
      return chunk ? { attempt: n, ...chunk } : fail(reply, 404, 'not_found', 'Вывода нет: программа ещё не запускалась.')
    })

    r.get('/runs', async (_req, reply) => (needDb(reply) ? reply : withNames(await listRuns(pool!))))

    // Раньше `/runs/:id`: иначе «recent» приняли бы за номер прогона.
    r.get<{ Querystring: { limit?: string } }>('/runs/recent', async (req, reply) => {
      if (needDb(reply)) return reply
      const n = req.query.limit === undefined ? 20 : Number(req.query.limit)
      if (!Number.isInteger(n) || n < 1) return fail(reply, 400, 'bad_params', 'limit — целое число от 1 до 100.')
      const list = await recentRuns(pool!, Math.min(n, 100))
      await withNames(list.map((d) => d.run))
      return list
    })

    r.get<{ Querystring: { item?: string } }>('/results', async (req, reply) => {
      if (needDb(reply)) return reply
      if (!req.query.item) return fail(reply, 400, 'bad_params', 'Нужен ?item=<имя загруженного файла>.')
      const found = await resultsFor(pool!, req.query.item)
      await withNames(found.map((x) => x.run))
      return found
    })

    r.get<{ Params: { id: string } }>('/runs/:id', async (req, reply) => {
      if (needDb(reply)) return reply
      const detail = await getRun(pool!, req.params.id)
      if (!detail) return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      await withNames([detail.run])
      return detail
    })

    // «Стоп» (шаг 4). Сервер только записывает просьбу; до карты её доводит воркер. 200 — остановлен сразу (карту не
    // трогал), 202 — принято, воркер гасит задачу (повторное нажатие даёт тот же ответ), 409 — прогон уже закончен.
    r.post<{ Params: { id: string } }>('/runs/:id/cancel', async (req, reply) => {
      if (needDb(reply)) return reply
      const out = await requestCancel(pool!, req.params.id)
      if (out.kind === 'not_found') return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      if (out.kind === 'finished') return fail(reply, 409, 'already_finished', `Прогон уже закончен (${out.status}) — останавливать нечего.`)
      const detail = (await getRun(pool!, req.params.id))!
      await withNames([detail.run])
      return reply.code(out.kind === 'cancelled' ? 200 : 202).send(detail.run)
    })

    r.post<{ Params: { id: string; seq: string }; Body: { starred?: unknown } }>('/runs/:id/steps/:seq/star', async (req, reply) => {
      if (needDb(reply)) return reply
      const starred = (req.body as { starred?: unknown } | null)?.starred
      if (typeof starred !== 'boolean') return fail(reply, 400, 'bad_params', 'Нужно тело { "starred": true | false }.')
      const ok = /^\d+$/.test(req.params.seq) && (await starStep(pool!, req.params.id, Number(req.params.seq), starred))
      return ok ? reply.code(204).send() : fail(reply, 404, 'not_found', `Нет шага ${req.params.seq} у прогона «${req.params.id}».`)
    })

    r.post<{ Params: { id: string } }>('/runs/:id/hide', async (req, reply) => {
      if (needDb(reply)) return reply
      return (await hideRun(pool!, req.params.id)) ? reply.code(204).send() : fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
    })

    r.get<{ Params: { id: string }; Querystring: { starred?: string } }>('/runs/:id/zip', async (req, reply) => {
      if (needDb(reply)) return reply
      const detail = await getRun(pool!, req.params.id)
      if (!detail) return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      const onlyStarred = req.query.starred === '1'
      const plan = await planZip(detail, (id) => config.roots.find((r) => r.id === (id ?? 'outputs'))?.path, onlyStarred)
      if (plan.files.length === 0) {
        return fail(reply, 404, 'not_found', onlyStarred ? 'Нет отмеченных результатов, которые лежат на диске.' : 'В прогоне нет готовых результатов на диске.')
      }
      reply.header('content-type', 'application/zip')
      reply.header('content-disposition', `attachment; filename="${detail.run.pipelineId}-${detail.run.id.slice(0, 8)}.zip"`)
      return reply.send(zipStream(plan))
    })

    r.get<{ Querystring: { family?: string } }>('/loras', async (req) => listLoras(config.loraRoot, req.query.family, families))

    r.get('/loras/families', async () => knownFamilies().map((id) => ({ id, label: familyLabel(id) })))

    r.post<{ Body: { name?: unknown; family?: unknown } }>('/loras/family', async (req, reply) => {
      const b = req.body
      if (!b || typeof b.name !== 'string' || !(typeof b.family === 'string' || b.family === null)) return fail(reply, 400, 'bad_params', 'Нужно тело { name, family } (family — семейство или null).')
      if (b.family !== null && !knownFamilies().includes(b.family)) return fail(reply, 400, 'bad_params', `Семейство «${b.family}» не объявлено ни одним пайплайном (есть: ${knownFamilies().join(', ')}).`)
      // Имя — только из списка файлов: так обходы вроде «../» не пройдут.
      const file = (await listLoras(config.loraRoot, undefined, families)).find((f) => f.name === b.name)
      if (!file) return fail(reply, 404, 'not_found', `Нет LoRA «${b.name}».`)
      families.set('lora', file.name, b.family)
      return (await listLoras(config.loraRoot, undefined, families)).find((f) => f.name === file.name)
    })

    const isKind = (k: unknown): k is ModelKind => MODEL_KINDS.includes(k as ModelKind)

    r.get<{ Querystring: { kind?: string; family?: string } }>('/models', async (req, reply) => {
      const { kind, family } = req.query
      if (kind !== undefined && !isKind(kind)) return fail(reply, 400, 'bad_params', `kind — одно из: ${MODEL_KINDS.join(', ')}.`)
      return listModels(config.modelsRoot, kind as ModelKind | undefined, families, family)
    })

    r.post<{ Body: { kind?: unknown; name?: unknown; family?: unknown } }>('/models/family', async (req, reply) => {
      const b = req.body
      if (!b || !isKind(b.kind) || typeof b.name !== 'string' || !(typeof b.family === 'string' || b.family === null)) return fail(reply, 400, 'bad_params', 'Нужно тело { kind, name, family } (family — семейство или null).')
      if (b.family !== null && !knownFamilies().includes(b.family)) return fail(reply, 400, 'bad_params', `Семейство «${b.family}» не объявлено ни одним пайплайном (есть: ${knownFamilies().join(', ')}).`)
      if (NO_FAMILY_KINDS.includes(b.kind)) return fail(reply, 400, 'bad_params', `У моделей вида «${b.kind}» семейств нет.`)
      const file = listModels(config.modelsRoot, b.kind, families).find((f) => f.name === b.name) // имя — только из списка файлов
      if (!file) return fail(reply, 404, 'not_found', `Нет модели «${b.name}» вида «${b.kind}».`)
      families.set('model', `${b.kind}:${file.name}`, b.family)
      return listModels(config.modelsRoot, b.kind, families).find((f) => f.name === file.name)
    })

    r.post<{ Querystring: { family?: string; name?: string } }>('/loras/upload', async (req, reply) => {
      const { family, name } = req.query
      if (!family || !name) return fail(reply, 400, 'bad_params', 'Нужны ?family=<семейство>&name=<файл>.safetensors.')
      try {
        return await storeLora(config.loraRoot, family, name, req.raw, families)
      } catch (e) {
        if (!(e instanceof BadLora)) throw e
        reply.header('connection', 'close')
        return fail(reply, 400, 'bad_params', e.message)
      }
    })

    r.post<{ Body: { url?: string; family?: string } }>('/loras/fetch', async (req, reply) => {
      const b = req.body
      if (!b || typeof b.url !== 'string' || typeof b.family !== 'string') return fail(reply, 400, 'bad_params', 'Нужно тело { url, family }.')
      try {
        const { name } = await startFetch(config.loraRoot, b.family, b.url, { fetchFn: deps.fetchFn, token: deps.civitaiToken, families })
        return reply.code(202).send({ accepted: true, name })
      } catch (e) {
        if (!(e instanceof BadLora)) throw e
        return fail(reply, 400, 'bad_params', e.message)
      }
    })

    r.post<{ Body: NewRun }>('/quote', async (req, reply) => {
      const p = await prep(req.body, reply)
      if (!p) return reply
      const { perStep, ...quote } = await quoteRun(pool, config, p.found, p.req, p.meta)
      // Отдых карты растягивает только её работу: программа без карты (шаг 10) идёт столько, сколько идёт.
      const wallSeconds = needsCard(p.found.pipeline) ? Math.ceil((quote.seconds * 100) / (config.gpuDuty ? readDuty(config.gpuDuty.settings).duty : 100)) : perStep.reduce((a, b) => a + b, 0)
      // Лимит называем здесь же: форма сравнивает оценку с тем же числом, что и сервер при постановке (`createRun`).
      return { ...quote, wallSeconds, budget: p.req.budgetCredits ?? config.defaultBudget } satisfies Quote
    })

    // Согласие на цену (шаг 5). Тело — отпечаток, на который человек отвечает «да» (`paramsHash` из вопроса).
    // 200 — прогон встал в очередь; 409 `approval_mismatch` — «да» сказано не на тот запуск или запуск с тех пор
    // изменился; 409 `not_waiting` — согласие этому прогону не нужно.
    r.post<{ Params: { id: string }; Body: { paramsHash?: unknown } }>('/runs/:id/approve', async (req, reply) => {
      if (needDb(reply)) return reply
      const hash = req.body?.paramsHash
      if (typeof hash !== 'string' || !hash) return fail(reply, 400, 'bad_params', 'Нужен paramsHash — отпечаток запуска, на который даётся согласие.')
      const before = await getRun(pool!, req.params.id)
      if (!before) return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      // Отпечаток прогона, как он запустился бы сейчас: граф берётся из каталога, а не из того, что было при вопросе.
      const input = (await pool!.query('SELECT input FROM runs WHERE id = $1', [req.params.id])).rows[0]!.input
      const lp = runnableOf(catalog, input)
      const out = await approveRun(pool!, req.params.id, hash, lp ? runHash(lp, input) : null, config.approvalTtlMs)
      if (out.kind === 'not_found') return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      if (out.kind === 'not_waiting') return fail(reply, 409, 'not_waiting', `Этому прогону согласие не нужно (${out.status}).`)
      if (out.kind === 'mismatch') return fail(reply, 409, 'approval_mismatch', out.message)
      const detail = (await getRun(pool!, req.params.id))!
      await withNames([detail.run])
      return detail.run
    })

    // Журнал (шаг 6): исходы, числа урока 06 и сбои по видам за последние `days` суток; 0 — за всё время.
    r.get<{ Querystring: { days?: string } }>('/journal', async (req, reply) => {
      if (needDb(reply)) return reply
      const days = req.query.days === undefined ? 7 : Number(req.query.days)
      if (!Number.isInteger(days) || days < 0 || days > 3650) return fail(reply, 400, 'bad_params', 'days — целое число суток от 0 (за всё время) до 3650.')
      return journal(pool!, days)
    })

    // Поток событий прогона (шаг 4б). Первое подключение называет номер в адресе (`afterId`), при обрыве браузер сам
    // присылает `Last-Event-ID`. Отдаём всё после номера и держим соединение: новые события идут по мере записи.
    r.get<{ Params: { id: string }; Querystring: { afterId?: string } }>('/runs/:id/events', async (req, reply) => {
      if (needDb(reply)) return reply
      const header = req.headers['last-event-id']
      const cursor = eventCursor(typeof header === 'string' ? header : undefined, req.query.afterId)
      if (cursor === null) return fail(reply, 400, 'bad_cursor', 'Номер события (afterId или Last-Event-ID) должен быть целым числом от нуля.')
      if (!(await runExists(pool!, req.params.id))) return fail(reply, 404, 'not_found', `Нет прогона «${req.params.id}».`)
      reply.hijack()
      streamRunEvents({ pool: pool!, runId: req.params.id, cursor, req: req.raw, res: reply.raw, bell: deps.bell, live: deps.live, pollMs: deps.eventsPollMs ?? 2000 })
      return reply
    })

  }

  app.register(routes)
  app.register(routes, { prefix: '/api' })

  return app
}
