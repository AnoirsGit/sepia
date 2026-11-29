// Сборка Fastify-приложения. Отдельная функция, чтобы тесты слали запросы через app.inject без порта.
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import type { ApiError, NewRun } from '../../shared/types.ts'
import type { Config } from './config.ts'
import type { Catalog } from './pipelines.ts'
import { gpuStatus } from './comfy.ts'
import { ping } from './db.ts'
import { makeQuote, validateParams } from './quote.ts'
import { BadUpload, MAX_BYTES, storeUpload } from './uploads.ts'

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

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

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
  const app = Fastify({ logger: false, bodyLimit: MAX_BYTES })

  // Тело загрузки — сырой файл, не multipart: берём любой тип, кроме JSON, как есть байтами.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))

  app.setNotFoundHandler((req, reply) => fail(reply, 404, 'not_found', `Нет такого адреса: ${req.method} ${req.url.split('?')[0]}`))
  app.setErrorHandler((err: any, _req, reply) => {
    if (err.statusCode && err.statusCode < 500) return fail(reply, err.statusCode === 404 ? 404 : 400, 'bad_params', 'Запрос не разобран: ' + err.message)
    return fail(reply, 500, 'internal', 'Внутренняя ошибка сервера.')
  })

  app.get('/health', async () => ({ ok: true as const, version: VERSION, db: pool && (await ping(pool)) ? 'up' : 'down' }))

  app.get('/gpu', async () => gpuStatus(config.comfyUrl))

  // Быстрые сверху: первым идёт то, что запускают чаще и что дешевле по времени карты (апскейл).
  app.get('/pipelines', async () =>
    [...catalog.items.values()].map((x) => x.pipeline).sort((p, q) => p.estSeconds - q.estSeconds || p.id.localeCompare(q.id)),
  )

  app.get<{ Params: { id: string } }>('/pipelines/:id', async (req, reply) => {
    const found = catalog.items.get(req.params.id)
    if (!found) return fail(reply, 404, 'not_found', `Нет пайплайна «${req.params.id}».`)
    return found.pipeline
  })

  app.post<{ Querystring: { name?: string } }>('/uploads', async (req, reply) => {
    const name = req.query.name
    if (!name) return fail(reply, 400, 'bad_params', 'Укажите имя файла: POST /uploads?name=<имя файла>.')
    if (!Buffer.isBuffer(req.body)) return fail(reply, 400, 'bad_params', 'Тело запроса — сам файл, не JSON.')
    try {
      return await storeUpload(config.dataDir, name, req.body)
    } catch (e) {
      if (e instanceof BadUpload) return fail(reply, 400, 'bad_params', e.message)
      throw e
    }
  })

  // Отдача файлов: имя только из безопасных символов, поэтому выйти из папки нельзя.
  async function sendFile(reply: FastifyReply, folder: 'uploads' | 'outputs', name: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes('..')) return fail(reply, 404, 'not_found', 'Файла нет.')
    try {
      const bytes = await readFile(join(config.dataDir, folder, name))
      return reply.type(MIME[extname(name).toLowerCase()] ?? 'application/octet-stream').send(bytes)
    } catch {
      return fail(reply, 404, 'not_found', 'Файла нет.')
    }
  }
  app.get<{ Params: { name: string } }>('/files/uploads/:name', (req, reply) => sendFile(reply, 'uploads', req.params.name))
  app.get<{ Params: { name: string } }>('/files/outputs/:name', (req, reply) => sendFile(reply, 'outputs', req.params.name))

  app.post<{ Body: NewRun }>('/quote', async (req, reply) => {
    const body = req.body
    if (!body || typeof body !== 'object' || Buffer.isBuffer(body) || typeof body.pipelineId !== 'string') {
      return fail(reply, 400, 'bad_params', 'Нужно тело JSON с полем pipelineId.')
    }
    const found = catalog.items.get(body.pipelineId)
    if (!found) return fail(reply, 404, 'not_found', `Нет пайплайна «${body.pipelineId}».`)
    if (body.params !== undefined && (typeof body.params !== 'object' || body.params === null || Array.isArray(body.params))) {
      return fail(reply, 400, 'bad_params', 'params должен быть объектом.')
    }
    if (body.items !== undefined && !Array.isArray(body.items)) return fail(reply, 400, 'bad_params', 'items должен быть списком.')
    const errors = validateParams(found.pipeline, body)
    if (errors.length) return fail(reply, 400, 'bad_params', errors.join('; ') + '.')
    return makeQuote(found.pipeline, body)
  })

  for (const stub of STUBS) {
    app.route({
      method: stub.method,
      url: stub.url,
      handler: (_req, reply) => fail(reply, 501, 'not_implemented', `Этот адрес заработает на этапе ${stub.stage}.`, stub.stage),
    })
  }

  return app
}
