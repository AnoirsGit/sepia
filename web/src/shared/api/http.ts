import type { Api, ApiError, NewRun, RunEvent } from '@contract'
import { ApiFail } from './errors'
import { useConnection } from './connection'

const BASE = '/api'

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(BASE + path, init)
  } catch {
    throw new ApiFail({ error: 'network', message: 'Сервис sepia не отвечает. Проверь, что он запущен.' })
  }
  if (!res.ok) {
    let body: Partial<ApiError> = {}
    try {
      body = await res.json()
    } catch {
      /* тело не JSON — скажем по коду */
    }
    throw new ApiFail({
      error: body.error ?? `http_${res.status}`,
      message: body.message ?? `Сервер ответил ${res.status}.`,
      stage: body.stage,
    })
  }
  return (await res.json()) as T
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// Все типы событий: именованные SSE-события не попадают в onmessage, их нужно слушать по имени.
const EVENT_TYPES: RunEvent['type'][] = [
  'run.queued', 'run.claimed', 'run.reclaimed', 'step.submitted', 'step.progress', 'step.succeeded',
  'step.failed', 'step.unknown', 'step.reconciled', 'run.waiting_approval', 'run.approved',
  'run.cancel_requested', 'run.cancelled', 'run.succeeded', 'run.failed',
]

export function createHttpApi(): Api {
  return {
    health: () => call('/health'),
    gpu: () => call('/gpu'),
    listPipelines: () => call('/pipelines'),
    getPipeline: (id) => call(`/pipelines/${encodeURIComponent(id)}`),
    async upload(file, name) {
      // Формат тела в контракте не описан — берём обычную форму с полем `file` (см. отчёт).
      const form = new FormData()
      form.append('file', file, name)
      const list = await call<Array<{ url: string }>>('/uploads', { method: 'POST', body: form })
      // Сервер отдаёт адрес вида /files/uploads/x.png; из браузера он живёт под /api.
      return list.map((u) => ({ ...u, url: u.url.startsWith('/') ? BASE + u.url : u.url })) as Awaited<ReturnType<Api['upload']>>
    },
    quote: (req: NewRun) => call('/quote', json(req)),
    createRun: (req) => call('/runs', json(req)),
    listRuns: () => call('/runs'),
    getRun: (id) => call(`/runs/${encodeURIComponent(id)}`),
    cancelRun: (id) => call(`/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    approveRun: (id, paramsHash) => call(`/runs/${encodeURIComponent(id)}/approve`, json({ paramsHash })),
    subscribe(runId, afterId, onEvent) {
      // Браузер сам переподключается и шлёт Last-Event-ID; на самый первый раз номер идёт в адресе.
      const es = new EventSource(`${BASE}/runs/${encodeURIComponent(runId)}/events?afterId=${afterId}`)
      const handle = (m: MessageEvent) => {
        try {
          onEvent(JSON.parse(m.data) as RunEvent)
        } catch {
          /* битое событие пропускаем: следующий перезапрос списка всё выправит */
        }
      }
      es.onopen = () => useConnection.getState().set('open')
      es.onerror = () => useConnection.getState().set('lost')
      es.onmessage = handle
      for (const t of EVENT_TYPES) es.addEventListener(t, handle as EventListener)
      return () => {
        es.close()
        useConnection.getState().set('idle')
      }
    },
  }
}
