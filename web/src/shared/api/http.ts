import type { Api, ApiError, ComfyResultsPage, LoraFile, NewRun, RunEvent, Upload } from '@contract'
import { ApiFail } from './errors'
import { useUploadProgress } from './uploadProgress'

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
  'run.queued', 'run.claimed', 'run.waiting_comfy', 'run.comfy_back', 'run.reclaimed', 'run.planned', 'step.cancelled', 'step.submitted', 'step.progress', 'step.succeeded',
  'step.failed', 'step.skipped', 'step.unknown', 'step.reconciled', 'run.waiting_approval', 'run.approved', 'approval.granted', 'approval.used',
  'run.cancel_requested', 'run.cancelled', 'run.succeeded', 'run.failed',
]

export function createHttpApi(): Api {
  return {
    health: () => call('/health'),
    gpu: () => call('/gpu'),
    executor: () => call('/executor'),
    setDesired: (desired) => call('/executor/desired', json({ desired })),
    setHold: (until) => call('/executor/hold', json({ until })),
    comfyQueue: () => call('/comfy/queue'),
    listPipelines: () => call('/pipelines'),
    getPipeline: (id) => call(`/pipelines/${encodeURIComponent(id)}`),
    listTasks: () => call('/tasks'),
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
    comfyResults: async (limit, before) => {
      const q = new URLSearchParams({ ...(limit ? { limit: String(limit) } : {}), ...(before ? { before } : {}) })
      const page = await call<ComfyResultsPage>(`/comfy/results${q.size ? `?${q}` : ''}`)
      // Адреса превью и файла сервер отдаёт от корня; из браузера они живут под /api.
      return { ...page, batches: page.batches.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i, thumb: BASE + i.thumb, file: BASE + i.file })) })) }
    },
    comfyMeta: (item) => call(`/comfy/results/meta?${new URLSearchParams({ item })}`),
    fsRoots: () => call('/fs/roots'),
    fsList: (root, path, sort) => call(`/fs/list?${new URLSearchParams({ root, path, ...(sort ? { sort } : {}) })}`),
    fsMkdir: async (root, path) => { await call('/fs/mkdir', json({ root, path })) },
    fsThumbUrl: (root, path) => `${BASE}/fs/thumb?${new URLSearchParams({ root, path })}`,
    listPlaces: () => call('/fs/places'),
    addPlace: (root, path, label) => call('/fs/places', json({ root, path, ...(label ? { label } : {}) })),
    deletePlace: async (id) => { await call(`/fs/places/${encodeURIComponent(id)}`, { method: 'DELETE' }) },
    resultsFor: (item) => call(`/results?item=${encodeURIComponent(item)}`),
    createRun: (req) => call('/runs', json(req)),
    listRuns: () => call('/runs'),
    listLoras: (family) => call(`/loras${family ? `?family=${encodeURIComponent(family)}` : ''}`),
    // Загрузка идёт через XMLHttpRequest: у fetch нет хода отправки, а для файла в сотни мегабайт полоса нужна.
    getNodes: (id, all) => call(`/pipelines/${encodeURIComponent(id)}/nodes${all ? '?all=1' : ''}`),
    listModels: (kind, family) => {
      const q = new URLSearchParams()
      if (kind) q.set('kind', kind)
      if (family) q.set('family', family)
      return call(`/models${q.size ? `?${q}` : ''}`)
    },
    setModelFamily: (kind, name, family) => call('/models/family', json({ kind, name, family })),
    loraFamilies: () => call('/loras/families'),
    setLoraFamily: (name, family) => call('/loras/family', json({ name, family })),
    uploadLora: (file, name, family) => new Promise((resolve, reject) => {
      const x = new XMLHttpRequest()
      x.open('POST', `${BASE}/loras/upload?family=${encodeURIComponent(family)}&name=${encodeURIComponent(name)}`)
      x.upload.onprogress = (e) => { if (e.lengthComputable) useUploadProgress.getState().set(Math.round((e.loaded / e.total) * 100)) }
      x.onerror = () => { useUploadProgress.getState().set(null); reject(new ApiFail({ error: 'network', message: 'Сервис sepia не отвечает. Проверь, что он запущен.' })) }
      x.onload = () => {
        useUploadProgress.getState().set(null)
        let body: unknown = null
        try { body = JSON.parse(x.responseText) } catch { /* не JSON */ }
        if (x.status >= 200 && x.status < 300) resolve(body as LoraFile)
        else { const b = (body ?? {}) as Partial<ApiError>; reject(new ApiFail({ error: b.error ?? `http_${x.status}`, message: b.message ?? `Сервер ответил ${x.status}.`, stage: b.stage })) }
      }
      x.send(file)
    }),
    fetchLora: (url, family) => call('/loras/fetch', json({ url, family })),
    starStep: async (runId, seq, starred) => { await call(`/runs/${encodeURIComponent(runId)}/steps/${seq}/star`, json({ starred })) },
    hideRun: async (runId) => { await call(`/runs/${encodeURIComponent(runId)}/hide`, { method: 'POST' }) },
    zipUrl: (runId, starred) => `${BASE}/runs/${encodeURIComponent(runId)}/zip${starred ? '?starred=1' : ''}`,
    recentRuns: (limit = 20) => call(`/runs/recent?limit=${limit}`),
    getRun: (id) => call(`/runs/${encodeURIComponent(id)}`),
    cancelRun: (id) => call(`/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    approveRun: (id, paramsHash) => call(`/runs/${encodeURIComponent(id)}/approve`, json({ paramsHash })),
    journal: (days) => call(`/journal?days=${days}`),
    listVideos: () => call('/videos'),
    videoCheck: (id) => call(`/videos/check?id=${encodeURIComponent(id)}`),
    videoUrl: (id) => `${BASE}/videos/file?id=${encodeURIComponent(id)}`,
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
