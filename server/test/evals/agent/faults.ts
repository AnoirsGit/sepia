// Шаг 13и: прослойка поломок. Стоит на проводе между двумя участниками — воркером и подделкой ComfyUI («comfy»)
// или MCP-сервером и API sepia («api») — и по правилам сценария портит отдельные запросы: обрывает до приёма или после,
// задерживает, отвечает 500. Остальное пропускает как есть, потоком: поток событий (SSE) через неё тоже идёт.
//
// Поломка на проводе, а не в коде: ни сервер, ни воркер не знают, что их испытывают, — так же, как не знают о
// настоящем обрыве сети. И правило всегда называет, где именно рвать: «ответ на POST /prompt потерялся после приёма»
// — это сбой `timeout_after_accept` из урока 02, «соединение сброшено до приёма» — `timeout_before_accept`.
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'

/** Что сделать с запросом, который подошёл под правило. */
export type FaultKind =
  | 'drop-request' // оборвать соединение, не отдав запрос дальше: до приёма, провайдер о нём не узнал
  | 'drop-response' // отдать запрос, дождаться ответа и оборвать соединение: провайдер принял, ответ потерялся
  | 'delay' // подержать `ms`, потом отдать как есть
  | 'status' // ответить `status` (500), не отдавая дальше: до приёма
  | 'status-after' // отдать, дождаться ответа и подменить его на `status`: провайдер принял, а сказал «ошибка»

export interface FaultRule {
  /** «POST /prompt», «GET /history/», «* /api/jobs/»: метод (или *) и начало пути. */
  match: string
  do: FaultKind
  ms?: number
  status?: number
  /** Сколько первых подходящих запросов пропустить без поломки. */
  after?: number
  /** Скольким запросам после пропущенных навредить; 0 — всем. По умолчанию один. */
  times?: number
}

/** Строка журнала прослойки: что прошло и что с ним сделали. По журналу видно, что поломка правда случилась. */
export interface WireRecord { method: string; path: string; fault: FaultKind | null; upstream: number | null }

export interface FaultProxy {
  url: string
  /** Добавить правило по ходу сценария (поломка «с этого момента»). */
  add(rule: FaultRule): void
  log: WireRecord[]
  /** Сколько запросов, подходящих под `match`, сейчас в пути (ждут задержки или ответа). */
  inflight(match: string): number
  /** Сколько раз сработало каждое правило: поломка, которая не сработала, ничего не проверила. */
  fired(): Array<{ rule: FaultRule; hit: number }>
  close(): Promise<void>
}

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'])

function matches(match: string, method: string, path: string): boolean {
  const sp = match.indexOf(' ')
  const m = match.slice(0, sp)
  return (m === '*' || m === method) && path.startsWith(match.slice(sp + 1))
}

/** Прослойка перед `target` (http://127.0.0.1:порт). Правила — по порядку: срабатывает первое подошедшее. */
export async function faultProxy(target: string, rules: FaultRule[] = []): Promise<FaultProxy> {
  const live = rules.map((r) => ({ rule: r, seen: 0, hit: 0 }))
  const log: WireRecord[] = []
  const inflight: Array<{ method: string; path: string }> = []
  const up = new URL(target)

  /** Правило для этого запроса или null; счётчики правила двигаются здесь, по одному на запрос. */
  const pick = (method: string, path: string): FaultRule | null => {
    for (const l of live) {
      if (!matches(l.rule.match, method, path)) continue
      l.seen++
      if (l.seen <= (l.rule.after ?? 0)) continue
      const times = l.rule.times ?? 1
      if (times !== 0 && l.hit >= times) continue
      l.hit++
      return l.rule
    }
    return null
  }

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? 'GET'
    const path = req.url ?? '/'
    const rule = pick(method, path.split('?')[0]!)
    const rec: WireRecord = { method, path, fault: rule?.do ?? null, upstream: null }
    log.push(rec)
    if (rule?.do === 'drop-request') return void req.socket.destroy()
    const chunks: Buffer[] = []
    try {
      for await (const c of req) chunks.push(c as Buffer)
    } catch {
      return // зовущий сам оборвал запрос (его убили kill -9): дальше отдавать нечего
    }
    if (rule?.do === 'status') {
      res.writeHead(rule.status ?? 500, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ error: { message: 'поломка прослойки: ответ до приёма' } }))
    }
    const me = { method, path }
    inflight.push(me)
    const done = () => { const i = inflight.indexOf(me); if (i >= 0) inflight.splice(i, 1) }
    if (rule?.do === 'delay') await new Promise((r) => setTimeout(r, rule.ms ?? 1000))
    const body = Buffer.concat(chunks)
    const headers: IncomingHttpHeaders = {}
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v
    if (body.length || method === 'POST') headers['content-length'] = String(body.length)
    const out = request({ host: up.hostname, port: up.port, method, path, headers }, (ur) => {
      rec.upstream = ur.statusCode ?? null
      if (rule?.do === 'drop-response' || rule?.do === 'status-after') {
        // Ответ провайдера дочитываем целиком: принятое им — принято, и только потом портим то, что дойдёт до зовущего.
        ur.resume()
        ur.on('end', () => {
          done()
          if (rule.do === 'drop-response') return void req.socket.destroy()
          res.writeHead(rule.status ?? 500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'поломка прослойки: ответ после приёма' } }))
        })
        return
      }
      const h: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(ur.headers)) if (v !== undefined && !HOP.has(k)) h[k] = v
      res.writeHead(ur.statusCode ?? 502, h)
      ur.pipe(res)
      ur.on('end', done)
      ur.on('error', () => { done(); res.destroy() })
    })
    out.on('error', () => { done(); req.socket.destroy() }) // по ту сторону никого: для зовущего это обрыв
    // Зовущий ушёл (поток событий закрыт по сроку, процесс убит) — закрываем и наш запрос, иначе поток висел бы вечно.
    res.on('close', () => { done(); if (!res.writableFinished) out.destroy() })
    out.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url,
    log,
    add: (rule) => { live.push({ rule, seen: 0, hit: 0 }) },
    inflight: (match) => inflight.filter((x) => matches(match, x.method, x.path.split('?')[0]!)).length,
    fired: () => live.map((l) => ({ rule: l.rule, hit: l.hit })),
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }),
  }
}
