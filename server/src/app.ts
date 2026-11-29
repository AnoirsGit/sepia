// Сборка Fastify-приложения. Отдельная функция, чтобы тесты слали запросы через app.inject без порта.
import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { ApiError, NewRun } from '../../shared/types.ts'
import type { Config } from './config.ts'
import type { Catalog } from './pipelines.ts'
import { sendFile } from './files.ts'
import { gpuStatus } from './comfy.ts'
import { ping } from './db.ts'
import { makeQuote, validateParams } from './quote.ts'
import { BadUpload, storeUpload } from './uploads.ts'

export const VERSION = '0.0.0'

export interface Deps {
  config: Config
  catalog: Catalog
  pool: pg.Pool | null // null — базу не подключали (тесты)
}

function fail(reply: FastifyReply, status: number, error: string, message: string, stage?: number) {
  const body: ApiError = stage === undefined ? { error, message } : { error, message, stage }
  return reply.code(status).send(body)
}

// Заглушки: адрес из контракта есть, настоящая работа — на этапе из таблицы контракта.
const STUBS: Array<{ method: 'GET' | 'POST'; url: string; stage: number }> = [
  { method: 'POST', url: '/runs', stage: 1 },
  { method: 'GET', url: '/runs', stage: 1 },
  { method: 'GET', url: '/runs/:id', stage: 1 },
  { method: 'POST', url: '/runs/:id/cancel', stage: 4 },
  { method: 'POST', url: '/runs/:id/approve', stage: 5 },
  { method: 'GET', url: '/runs/:id/events', stage: 4 },
]

export function buildApp(deps: Deps): FastifyInstance {
  const { config, catalog, pool } = deps
  const app = Fastify({ logger: false })

  // Тело запроса, кроме JSON, не читаем в память: хендлер получает сам поток и решает, куда его лить.
  // Поэтому видео на гигабайты не раздувают сервер. Лимиты считает uploads.ts.
  app.addContentTypeParser('*', (_req, payload, done) => done(null, payload))

  // Собранный интерфейс: если web/dist/index.html есть, сервер отдаёт его с корня.
  const webIndex = join(config.webDist, 'index.html')
  const webReady = existsSync(webIndex)

  /** Отдать файл из собранного интерфейса; путь не должен выйти из папки dist. */
  async function sendWeb(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const path = decodeURIComponent(req.url.split('?')[0]!)
    const abs = resolve(config.webDist, '.' + path)
    if (path !== '/' && abs.startsWith(resolve(config.webDist) + sep) && (await sendFile(req, reply, abs))) return true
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

  // Все адреса контракта — в одном плагине, подключённом дважды: на корне и под /api (один порт, docs/contract.md).
  async function routes(r: FastifyInstance) {
    r.get('/health', async () => ({ ok: true as const, version: VERSION, db: pool && (await ping(pool)) ? 'up' : 'down' }))

    r.get('/gpu', async () => gpuStatus(config.comfyUrl))

    // Быстрые сверху: первым идёт то, что запускают чаще и что дешевле по времени карты (апскейл).
    r.get('/pipelines', async () =>
      [...catalog.items.values()].map((x) => x.pipeline).sort((p, q) => p.estSeconds - q.estSeconds || p.id.localeCompare(q.id)),
    )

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

    // Отдача файлов: имя только из безопасных символов, поэтому выйти из папки нельзя.
    async function serve(req: FastifyRequest, reply: FastifyReply, folder: 'uploads' | 'outputs', name: string) {
      const ok = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..')
      if (ok && (await sendFile(req, reply, join(config.dataDir, folder, name)))) return reply
      return fail(reply, 404, 'not_found', 'Файла нет.')
    }
    r.get<{ Params: { name: string } }>('/files/uploads/:name', (req, reply) => serve(req, reply, 'uploads', req.params.name))
    r.get<{ Params: { name: string } }>('/files/outputs/:name', (req, reply) => serve(req, reply, 'outputs', req.params.name))

    r.post<{ Body: NewRun }>('/quote', async (req, reply) => {
      const body = req.body
      if (!body || typeof body !== 'object' || typeof body.pipelineId !== 'string') {
        return fail(reply, 400, 'bad_params', 'Нужно тело JSON с полем pipelineId.')
      }
      const found = catalog.items.get(body.pipelineId)
      if (!found) return fail(reply, 404, 'not_found', `Нет пайплайна «${body.pipelineId}».`)
      if (body.params !== undefined && (typeof body.params !== 'object' || body.params === null || Array.isArray(body.params))) {
        return fail(reply, 400, 'bad_params', 'params должен быть объектом.')
      }
      if (body.items !== undefined && !Array.isArray(body.items)) return fail(reply, 400, 'bad_params', 'items должен быть списком.')
      if (body.vary !== undefined && (typeof body.vary !== 'object' || body.vary === null || typeof body.vary.param !== 'string' || !Array.isArray(body.vary.values))) {
        return fail(reply, 400, 'bad_params', 'vary должен быть вида { param, values: [...] }.')
      }
      const errors = validateParams(found.pipeline, body)
      if (errors.length) return fail(reply, 400, 'bad_params', errors.join('; ') + '.')
      return makeQuote(found.pipeline, body)
    })

    for (const stub of STUBS) {
      r.route({
        method: stub.method,
        url: stub.url,
        handler: (_req, reply) => fail(reply, 501, 'not_implemented', `Этот адрес заработает на этапе ${stub.stage}.`, stub.stage),
      })
    }
  }

  app.register(routes)
  app.register(routes, { prefix: '/api' })

  return app
}
