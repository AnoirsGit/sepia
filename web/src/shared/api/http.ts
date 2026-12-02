import type { Api, ApiError, NewRun, Run, RunDetail, RunEvent, Upload } from '@contract'
import { ApiFail } from './errors'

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
  'step.failed', 'step.unknown', 'step.reconciled', 'run.waiting_approval', 'run.approved', 'approval.granted', 'approval.used',
  'run.cancel_requested', 'run.cancelled', 'run.succeeded', 'run.failed',
]

export function createHttpApi(): Api {
  return {
    health: () => call('/health'),
    gpu: () => call('/gpu'),
    listPipelines: () => call('/pipelines'),
    getPipeline: (id) => call(`/pipelines/${encodeURIComponent(id)}`),
    async upload(file, name) {
      // Сервер берёт сырое тело файла, а настоящее имя — в ?name= (не FormData).
      const list = await call<Upload[]>(`/uploads?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      })
      // Сервер отдаёт адрес вида /files/uploads/x.png; из браузера он живёт под /api.
      return list.map((u) => ({ ...u, url: u.url.startsWith('/') ? BASE + u.url : u.url }))
    },
    quote: (req: NewRun) => call('/quote', json(req)),
    listOutputDirs: () => call('/outputs/dirs'),
    planOutputs: (req) => call('/outputs/plan', json(req)),
    resultsFor: (item) => call(`/results?item=${encodeURIComponent(item)}`),
    createRun: (req) => call('/runs', json(req)),
    listRuns: () => call('/runs'),
    async recentRuns(limit = 20) {
      try {
        return await call<RunDetail[]>(`/runs/recent?limit=${limit}`)
      } catch (e) {
        // Сервер без ленты (до шага 1б-2): собираем её из списка прогонов и шагов — то же самое, но по запросу на прогон.
        if (!(e instanceof ApiFail) || (e.error !== 'not_found' && !e.error.startsWith('http_4'))) throw e
        const runs = (await call<Run[]>('/runs')).slice(0, limit)
        return Promise.all(runs.map(async (r) => ({ ...(await call<RunDetail>(`/runs/${encodeURIComponent(r.id)}`)), events: [] })))
      }
    },
    getRun: (id) => call(`/runs/${encodeURIComponent(id)}`),
    cancelRun: (id) => call(`/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    approveRun: (id, paramsHash) => call(`/runs/${encodeURIComponent(id)}/approve`, json({ paramsHash })),
    subscribe(runId, afterId, onEvent, onState) {
      // Браузер сам переподключается и шлёт Last-Event-ID; на самый первый раз номер идёт в адресе.
      const es = new EventSource(`${BASE}/runs/${encodeURIComponent(runId)}/events?afterId=${afterId}`)
      const handle = (m: MessageEvent) => {
        try {
          onEvent(JSON.parse(m.data) as RunEvent)
        } catch {
          /* битое событие пропускаем: следующий перезапрос списка всё выправит */
        }
      }
      es.onopen = () => onState?.('open')
      // EventSource сам переподключается и шлёт Last-Event-ID: нам остаётся сказать об этом словами.
      es.onerror = () => onState?.('reconnecting')
      es.onmessage = handle
      for (const t of EVENT_TYPES) es.addEventListener(t, handle as EventListener)
      return () => es.close()
    },
  }
}
