// Подделка всего `Api` в памяти. Нужна, пока настоящего движка нет: экраны живут на ней, а по мере шагов
// курса методы переключаются на сервер в stages.ts. Она не просто отдаёт картинки: прогоны идут по шагам,
// воркер «умирает», ответ «теряется» и сверяется — чтобы экраны видели всё, чему учит курс.
import { familyFromName } from '@/shared/lib/family'
import { unzipSync } from 'fflate'
import type {
  Api, ComfyBatch, ComfyJob, ComfyQueue, Executor, ExecutorState, Failure, FailureRow, GpuStatus, LoraFile, LoraUse, Media, ModelFile, ModelKind, NewRun, OutputPlan, Pipeline, Quote, Run, RunDetail, RunEvent, SaveOptions, Step, Upload, Vary,
} from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import productScene from '@pipelines/product-scene/pipeline.json'
import brandBanner from '@pipelines/brand-banner/pipeline.json'
import upscaleVideo from '@pipelines/upscale-video/pipeline.json'
import styleEdit from '@pipelines/style-edit/pipeline.json'
import krea2 from '@pipelines/krea2-i2i/pipeline.json'
import krea2Face from '@pipelines/krea2-face/pipeline.json'
import krea2FaceOnly from '@pipelines/krea2-face-only/pipeline.json'
import seedvr2Image from '@pipelines/seedvr2-image/pipeline.json'
import seedvr2Video from '@pipelines/seedvr2-video/pipeline.json'
import { buildTasks, diskKinds } from '@tasks'
import { mockNodes } from './mock-nodes'
import demoManifest from './demo-manifest.json'
import { ApiFail } from './errors'
import { useUploadProgress } from './uploadProgress'
import { NamingError, isFsItem, itemBase, planNames } from '../lib/naming'
import { createMockFs } from './mock-fs'

/** Бюджет прогона по умолчанию, кредитов (1 кредит = 1 с карты): 5 минут, как в примере docs/ui.md. */
export const DEFAULT_BUDGET = 300

export interface MockOptions {
  seed?: number
  now?: () => number
  /** Через сколько мс само делать шаг симуляции; 0 — не делать (тесты зовут `tick()` руками). */
  autoTickMs?: number
  /** Раз в сколько мс рвать поток событий на пару секунд; 0 — не рвать. */
  dropEveryMs?: number
  /** Шансы на каждом шаге: воркер умер / ответ потерялся. */
  chaos?: { died: number; unknown: number }
  /** Положить в начало готовые прогоны (по умолчанию да). */
  seedData?: boolean
}

export interface MockApi extends Api {
  /** Картинка файла из проводника (на сервере — GET /fs/thumb). Нужна окну сравнения для входов `fs:`. */
  /** Откуда взять оригинал по имени загруженного файла (на сервере это /files/uploads/:name). */
  originalUrl(name: string): string
  /** Один шаг симуляции (примерно «одна секунда жизни»). */
  tick(): void
  /** Поток событий вверх/вниз: имитация обрыва связи. */
  setStreamUp(up: boolean): void
  stop(): void
}

// Апскейл идёт первым: он главный сценарий (docs/ui.md), остальные — как лежат в pipelines/.
// SeedVR2 — ради «Апскейла»: в «Модели» он строки рядом с апскейлерами с диска (шаг 6в).
// Шаг 9б: пайплайны-команды «строки → звук» и «строки → текст». В репозитории таких нет (настоящие голос и модель —
// свои пайплайны вне git, шаги 9г и 9д); здесь они — чтобы лента показала плеер и текст на демо-данных. Файлы — /demo.
const lineParam = { name: 'text', type: 'text', label: 'Строки', node: 'job', input: 'text', required: true, max: 400 }
const demoVoice = {
  id: 'demo-voice', title: 'Строки → звук', description: 'Пайплайн-команда: каждая строка — свой шаг и свой wav.', kind: 'audio',
  params: [lineParam], each: { param: 'text', max: 40 }, output: { node: 'job', input: 'out' },
  runner: { kind: 'command', argv: ['say-line', '--text', '{param:text}', '--out', '{out}/line.wav'], ext: 'wav' }, vramGb: 6, estSeconds: 4, models: [],
}
const demoAnswers = {
  ...demoVoice, id: 'demo-answers', title: 'Строки → ответы', description: 'Пайплайн-команда: строка-вопрос → текст ответа.', kind: 'tool',
  runner: { kind: 'command', argv: ['answer', '--text', '{param:text}', '--out', '{out}/answer.txt'], ext: 'txt' },
}
const pipelines = [upscale, upscaleVideo, seedvr2Image, seedvr2Video, styleEdit, krea2, krea2Face, krea2FaceOnly, productScene, brandBanner, demoVoice, demoAnswers] as unknown as Pipeline[]

// Что показывает страница «Пайплайны» в отметке проверки: одна на месте, одна не проверена, у одной нет модели.
const CHECKS: Record<string, Pipeline['check']> = {
  upscale: { ok: true, missing: [], at: '2026-11-29T09:12:00Z' },
  'upscale-video': { ok: true, missing: [], at: '2026-11-29T09:12:00Z' },
  'style-edit': { ok: true, missing: [], at: '2026-11-29T09:12:00Z' },
  'product-scene': null,
  'brand-banner': { ok: false, missing: ['loras/qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors'], at: '2026-11-29T09:12:00Z' },
}

/** Детерминированный генератор: с тем же зерном и тесты, и сид-данные одинаковы. */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Хэш того, что человек разрешил: пайплайн, параметры, значения `each`. Поменялось что-то — хэш другой. */
export function paramsHash(req: NewRun): string {
  const p = Object.keys(req.params).sort().map((k) => `${k}=${String(req.params[k])}`).join('&')
  const v = req.vary ? `${req.vary.param}:${req.vary.values.join(',')}` : ''
  const l = (req.loras ?? []).map((x) => `${x.name}@${x.strength}`).join(',')
  const n = Object.entries(req.nodes ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([id, e]) => `${id}{${Object.keys(e).sort().map((k) => `${k}=${String(e[k])}`).join(',')}}`).join(';')
  return fnv(`${req.pipelineId}|${p}|${(req.items ?? []).join(',')}|${v}|${l}${n ? `|${n}` : ''}`)
}

/** Картинка-заглушка вместо настоящего результата: градиент от «зерна» + подпись. */
function placeholder(label: string): string {
  const hue = parseInt(fnv(label).slice(0, 4), 16) % 360
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${hue} 35% 30%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360} 40% 14%)"/></linearGradient></defs>` +
    `<rect width="320" height="400" fill="url(#g)"/><text x="160" y="205" fill="#fff" fill-opacity=".55" font-family="monospace" font-size="18" text-anchor="middle">${label.replace(/[<&>]/g, '')}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const IMAGE_RE = /\.(png|jpe?g|webp|bmp|gif)$/i
const mimeOf = (n: string) => (/\.png$/i.test(n) ? 'image/png' : /\.webp$/i.test(n) ? 'image/webp' : /\.gif$/i.test(n) ? 'image/gif' : 'image/jpeg')
const VIDEO_RE = /\.(mp4|mov|webm|mkv|m4v)$/i
const MANIFEST = demoManifest as unknown as Record<string, Media>
const demoMedia = (file: string): Media | null => MANIFEST[file] ?? null
/** Оригиналы демо: загрузки — только картинки и видео (звук и текст бывают лишь результатом, шаг 9б). */
const demoInput = (file: string) => demoMedia(file) as (Media & { kind: 'image' | 'video' }) | null
/** Секунды работы карты на шаг у демо-вариантов — разные, чтобы под картинками было что сравнивать. */
const DEMO_GPU_SECONDS: Record<string, number> = {
  '4x-UltraSharp': 9, '4x_NMKD-Siax_200k': 7, '4xLSDIR': 8, RealESRGAN_x4plus: 12, RealESRGAN_x2plus: 38,
}
const DEMO_GPU_SECONDS_VIDEO: Record<string, number> = { RealESRGAN_x2plus: 38, '4x-UltraSharp': 71, '4x_NMKD-Siax_200k': 55 }
/** Результат-картинка без настоящего файла (заглушка). */
const placeholderMedia = (url: string, gpuSeconds: number): NonNullable<Step['result']> => ({ url, path: '', gpuSeconds, kind: 'image', width: 320, height: 400, seconds: null, bytes: null })

/** Размеры и длина загруженного файла: читаем его же в браузере. В тестах (без document) честно null. */
function probeMedia(url: string, kind: 'image' | 'video'): Promise<Pick<Media, 'width' | 'height' | 'seconds'>> {
  const none = { width: null, height: null, seconds: null }
  if (typeof document === 'undefined' || !url) return Promise.resolve(none)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(none), 4000)
    if (kind === 'image') {
      const img = new Image()
      img.onload = () => { clearTimeout(timer); resolve({ width: img.naturalWidth, height: img.naturalHeight, seconds: null }) }
      img.onerror = () => { clearTimeout(timer); resolve(none) }
      img.src = url
    } else {
      const v = document.createElement('video')
      v.preload = 'metadata'
      v.onloadedmetadata = () => { clearTimeout(timer); resolve({ width: v.videoWidth, height: v.videoHeight, seconds: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : null }) }
      v.onerror = () => { clearTimeout(timer); resolve(none) }
      v.src = url
    }
  })
}
const blobUrl = (b: Blob) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(b) : '')

interface Rec {
  run: Run
  steps: Step[]
  events: RunEvent[]
  progress: number // % текущего шага
  ticksLeft: number
  ticksTotal: number
  chaosRolled: Set<number>
  unknownTicks: number
  paths: string[] // куда лягут результаты шагов (по seq − 1): считается при постановке
  skips: Set<number> // шаги, чьё имя занято при save.onTaken = skip: они пропустятся без карты
}

export function createMockApi(opts: MockOptions = {}): MockApi {
  const now = opts.now ?? (() => Date.now())
  const rng = mulberry32(opts.seed ?? 7)
  const chaos = opts.chaos ?? { died: 0.05, unknown: 0.06 }
  const recs = new Map<string, Rec>()
  const subs = new Set<{ runId: string; lastId: number; cb: (e: RunEvent) => void; onState?: (s: 'open' | 'reconnecting') => void }>()
  // Прогоны, которые воркер не берёт: показывают «некому взять» и зависшую сверку всегда, а не по случаю.
  const parked = new Set<string>()
  // ——— исполнитель (шаг 3): ComfyUI в подделке «спит, пока не нужен», запускается за пару секунд, пауза держит прогоны ———
  // `?exec=starting|sleeping|held|external|failed|offline` в адресе задаёт начальное состояние: так его видно без ожидания.
  const forced = (() => { try { return new URLSearchParams(globalThis.location?.search ?? '').get('exec') as ExecutorState | null } catch { return null } })()
  const ex = {
    state: (forced ?? 'ready') as ExecutorState,
    since: new Date(now() - (forced === 'starting' ? 23_000 : 40 * 60_000)).toISOString(),
    holdUntil: forced === 'held' ? new Date(now() + 3 * 3600_000).toISOString() : (null as string | null),
    desired: (forced === 'held' ? 'hold' : 'auto') as Executor['desired'],
    startsAt: null as number | null,
  }
  const REASONS: Partial<Record<ExecutorState, string>> = {
    ready: 'работает', starting: 'запускается…', sleeping: 'подниму, когда будет работа', external: 'занят не нами',
    failed: 'ComfyUI не запускается: start-limit-hit', offline: 'sepia-gate молчит: ПК не в сети или служба стоит',
  }
  const exView = (): Executor => ({
    name: 'anoir-pc', state: ex.state, since: ex.since, comfyOwned: ex.state === 'ready' || ex.state === 'starting', desired: ex.desired, holdUntil: ex.holdUntil, heartbeatAt: new Date(now()).toISOString(),
    reason: ex.state === 'held' ? `пауза до ${new Date(ex.holdUntil!).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}` : REASONS[ex.state] ?? '',
    vramUsedMb: ex.state === 'ready' || ex.state === 'external' ? 9600 : null, vramTotalMb: ex.state === 'ready' || ex.state === 'external' ? 16384 : null,
  })
  const setEx = (state: ExecutorState) => { ex.state = state; ex.since = new Date(now()).toISOString() }
  if (ex.state === 'starting') ex.startsAt = now() + 120_000 // принудительное «запускается» держится две минуты — успеть рассмотреть

  // Загруженные файлы по имени: на сервере их отдаёт /files/uploads/:name, здесь — адреса из браузера и демо-папки.
  const uploads = new Map<string, Upload>()
  // Что уже лежит в корне результатов: «пара готовых» файлов и результаты всех прогонов. Нужно правилу «занятое не затираем».
  // LoRA у «ComfyUI»: по нескольку на семейство, с триггерами; загрузка и скачивание по ссылке имитируются.
  const loras: LoraFile[] = [
    { name: 'qwen/anything2real_2601_A_final_patched.safetensors', family: 'qwen', bytes: 295_000_000, triggers: [], title: 'Anything2Real', familySource: 'file' },
    { name: 'qwen/Qwen-Image-Edit-2511-Anime-2000.safetensors', family: 'qwen', bytes: 590_000_000, triggers: ['anime style'], title: 'Anime 2511', familySource: 'folder' },
    { name: 'qwen/watercolor-soft.safetensors', family: 'qwen', bytes: 172_000_000, triggers: ['watercolor', 'soft edges'], title: null, familySource: 'folder' },
    { name: 'krea2/krea2_softwatercolor.safetensors', family: 'krea2', bytes: 168_000_000, triggers: [], title: 'Soft watercolor', familySource: 'folder' },
    { name: 'krea2/krea2_retroanime.safetensors', family: 'krea2', bytes: 168_000_000, triggers: ['retro anime'], title: 'Retro anime', familySource: 'folder' },
    { name: 'krea2/krea2_darkbrush.safetensors', family: 'krea2', bytes: 168_000_000, triggers: [], title: 'Dark brush', familySource: 'folder' },
    { name: 'krea2/krea2_neondrip.safetensors', family: 'krea2', bytes: 168_000_000, triggers: [], title: 'Neon drip', familySource: 'folder' },
    { name: 'krea2/anime-lineart-v2.safetensors', family: 'krea2', bytes: 212_000_000, triggers: ['anime lineart', 'cel shading'], title: 'Anime lineart v2', familySource: 'file' },
    { name: 'krea2/film-grain.safetensors', family: 'krea2', bytes: 98_000_000, triggers: ['film grain'], title: 'Film grain', familySource: 'folder' },
    { name: 'krea2/portrait-light.safetensors', family: 'krea2', bytes: 140_000_000, triggers: ['studio light', 'rim light'], title: 'Portrait light', familySource: 'folder' },
  ]
  // Модели у «ComfyUI»: как на диске владельца — часть в корне папки (семейство неизвестно), часть в папках.
  const models: ModelFile[] = [
    { name: 'krea2_turbo_int8_convrot.safetensors', kind: 'diffusion', family: 'krea2', familySource: 'name', bytes: 11_400_000_000 },
    { name: 'krea2/krea2_pn_fp8.safetensors', kind: 'diffusion', family: 'krea2', familySource: 'folder', bytes: 11_900_000_000 },
    { name: 'qwen-image-edit-2511-Q5_K_M.gguf', kind: 'diffusion', family: 'qwen', familySource: 'name', bytes: 14_600_000_000 },
    { name: 'WanVideo/Wan2.2-Enhanced-SVI-Camera.gguf', kind: 'diffusion', family: 'WanVideo', familySource: 'folder', bytes: 10_800_000_000 },
    { name: 'qwen3vl_4b_fp8_scaled.safetensors', kind: 'text_encoder', family: 'qwen', familySource: 'name', bytes: 4_900_000_000 },
    { name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', kind: 'text_encoder', family: 'qwen', familySource: 'name', bytes: 9_400_000_000 },
    { name: 'qwen_image_vae.safetensors', kind: 'vae', family: 'qwen', familySource: 'name', bytes: 254_000_000 },
    { name: 'wan_2.1_vae.safetensors', kind: 'vae', family: 'wan', familySource: 'name', bytes: 254_000_000 },
    { name: '4x-UltraSharp.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: '4x_NMKD-Siax_200k.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: '4xLSDIR.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: 'RealESRGAN_x4plus.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: 'RealESRGAN_x2plus.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: 'realesr-general-x4v3.pth', kind: 'upscale', family: null, familySource: null, bytes: 67_000_000 },
    { name: 'seedvr2_ema_3b_fp8_e4m3fn.safetensors', kind: 'seedvr2', family: null, familySource: null, bytes: 3_400_000_000 },
    { name: 'seedvr2_ema_7b_sharp_fp8_e4m3fn_mixed_block35_fp16.safetensors', kind: 'seedvr2', family: null, familySource: null, bytes: 8_300_000_000 },
  ]
  const fsm = createMockFs(now)
  const hidden = new Set<string>() // убранные из ленты прогоны: файлы остаются, из списков пропадают
  const takenPaths = new Set<string>(['cat__4x-UltraSharp.png', 'cat__upscale.png', 'клиент/баннеры/cat__4x-UltraSharp.png'])
  const ROOT = '~/Pictures/sepia'
  const OUTPUT_DIRS = ['клиент/баннеры', 'клиент/апскейл', 'личное/видео', 'тесты']
  let eventId = 0
  let streamUp = true
  const iso = (t = now()) => new Date(t).toISOString()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rng() * 16).toString(16)).join('')
  const pipelineOf = (id: string) => {
    const p = pipelines.find((x) => x.id === id)
    if (!p) throw new ApiFail({ error: 'not_found', message: `Нет пайплайна «${id}».` })
    return { ...p, check: CHECKS[p.id] ?? null }
  }

  function emit(rec: Rec, type: RunEvent['type'], payload: Record<string, unknown> = {}, at = now()) {
    const ev: RunEvent = { id: ++eventId, runId: rec.run.id, type, payload, createdAt: iso(at) }
    if (type === 'run.reclaimed') rec.run.reclaims += 1 // как у сервера: подборы после падения считаются по событиям
    // step.progress приходит только живьём и после переподключения не повторяется (docs/contract.md).
    if (type !== 'step.progress') rec.events.push(ev)
    for (const s of subs) if (s.runId === rec.run.id && streamUp && ev.id > s.lastId) { s.lastId = ev.id; s.cb(ev) }
  }

  function flush() {
    for (const s of subs) {
      if (!streamUp) continue
      const rec = recs.get(s.runId)
      if (!rec) continue
      for (const ev of rec.events) if (ev.id > s.lastId) { s.lastId = ev.id; s.cb(ev) }
    }
  }

  /** Отпечаток того, что стоит в прогоне: тот же, что показала оценка, — иначе согласие на сравнение моделей не сошлось бы. */
  const hashOf = (r: Run) => paramsHash({ pipelineId: r.pipelineId, params: r.params, items: r.items, vary: r.vary ?? undefined, loras: r.loras, nodes: r.nodes })
  const touch = (rec: Rec) => { rec.run.updatedAt = iso() }
  /** Копия прогона для клиента: `doneSteps` считается из шагов, чтобы список не ходил за каждым прогоном отдельно. */
  const view = (rec: Rec): Run => ({ ...structuredClone(rec.run), doneSteps: rec.steps.filter((s) => s.status === 'succeeded' || s.status === 'skipped').length })

  /** Шаги прогона. С `vary` их «файлы × значения»: seq = i × values.length + v + 1 (контракт, NewRun.vary). */
  function stepsFor(runId: string, items: Array<string | number>, at: number, vary: Vary | null): Step[] {
    const V = vary ? vary.values.length : 1
    return Array.from({ length: items.length * V }, (_, k) => ({
      runId, seq: k + 1, kind: 'generate' as const, status: 'pending' as const, idempotencyKey: `${runId}:${k + 1}`,
      providerJobId: null, item: items[Math.floor(k / V)]!, variant: vary ? vary.values[k % V]! : null,
      result: null, error: null, failure: null, updatedAt: iso(at), starred: false,
    }))
  }

  /** Проверка LoRA запроса — те же правила, что на сервере: своё семейство, известный файл, сила −2…2, не больше 6. */
  function checkLoras(req: NewRun, p: Pipeline): LoraUse[] {
    const list = req.loras ?? []
    if (!list.length) return []
    if (!p.lora) throw new ApiFail({ error: 'bad_params', message: `Пайплайн «${p.title}» не принимает свои LoRA.` })
    if (list.length > 6) throw new ApiFail({ error: 'bad_params', message: 'Больше 6 LoRA за раз нельзя.' })
    for (const l of list) {
      const f = loras.find((x) => x.name === l.name)
      if (!f || f.family !== p.lora.family) throw new ApiFail({ error: 'bad_params', message: `LoRA «${l.name}» нет среди файлов семейства «${p.lora.family}».` })
      if (!(l.strength >= -2 && l.strength <= 2)) throw new ApiFail({ error: 'bad_params', message: 'Сила LoRA должна быть от −2 до 2.' })
    }
    return list
  }

  /** Параметры `model` и `lora`: как на сервере — файл есть, семейство и формат подходят (иначе ComfyUI упал бы на карте). */
  function checkFiles(req: NewRun, p: Pipeline) {
    for (const prm of p.params) {
      const v = req.params[prm.name]
      if (typeof v !== 'string' || !v) continue
      if (prm.type === 'lora') {
        const f = loras.find((x) => x.name === v)
        if (!f || (prm.family && f.family !== prm.family)) throw new ApiFail({ error: 'bad_params', message: `«${prm.name}»: LoRA «${v}» ${f ? `— семейство «${f.family}», а нужно «${prm.family}»` : 'не найдена'}.` })
      } else if (prm.type === 'model') {
        const f = models.find((x) => x.kind === prm.kind && x.name === v)
        if (!f) throw new ApiFail({ error: 'bad_params', message: `«${prm.name}»: файла «${v}» нет среди моделей вида «${prm.kind}».` })
        if (prm.family && f.family && f.family !== prm.family) throw new ApiFail({ error: 'bad_params', message: `«${prm.name}»: «${v}» — семейство «${f.family}», а нужно «${prm.family}».` })
        if (prm.kind === 'diffusion' && String(prm.default ?? '').toLowerCase().endsWith('.gguf') !== v.toLowerCase().endsWith('.gguf')) throw new ApiFail({ error: 'bad_params', message: `«${prm.name}»: загрузчик пайплайна не откроет файл «${v}» (другой формат).` })
      }
    }
  }

  /** Правки нод: как на сервере — только существующие входы существующих нод, и не те, что уже задал параметр. */
  function checkNodes(req: NewRun, p: Pipeline) {
    if (!req.nodes) return
    const known = new Map(mockNodes(p.id, true).groups.flatMap((g) => g.inputs).map((i) => [`${i.nodeId}\0${i.input}`, i]))
    for (const [id, edits] of Object.entries(req.nodes)) {
      for (const [input, value] of Object.entries(edits)) {
        const i = known.get(`${id}\0${input}`)
        if (!i) throw new ApiFail({ error: 'bad_params', message: `Нода «${id}», вход «${input}»: такого входа нет.` })
        if (i.curatedBy) throw new ApiFail({ error: 'bad_params', message: `Нода «${i.title}» (${id}), вход «${input}»: его уже задаёт параметр «${i.curatedBy}», меняйте параметр.` })
        if ((i.type === 'int' || i.type === 'float') && typeof value !== 'number') throw new ApiFail({ error: 'bad_params', message: `Нода «${i.title}», вход «${input}»: нужно число.` })
        if (i.type === 'select' && i.options && !i.options.includes(String(value))) throw new ApiFail({ error: 'bad_params', message: `Нода «${i.title}», вход «${input}»: значение не из списка.` })
      }
    }
  }

  function varyOf(req: NewRun, p: Pipeline): Vary | null {
    if (!req.vary) return null
    if (req.vary.param === 'preset') {
      // Сравнение стилей: значения — id наборов пайплайна; неизвестный id — bad_params, как на сервере.
      const bad = req.vary.values.find((v) => !p.presets?.some((x) => x.id === v))
      if (!p.presets?.length || bad !== undefined) throw new ApiFail({ error: 'bad_params', message: `Нет стиля «${bad ?? 'preset'}» у пайплайна «${p.title}».` })
      if (req.vary.values.length < 1) throw new ApiFail({ error: 'bad_params', message: 'Для сравнения нужно хотя бы одно значение.' })
      return req.vary
    }
    const prm = p.params.find((x) => x.name === req.vary!.param)
    if (!prm || !(prm.compare || prm.type === 'select' || prm.type === 'int' || prm.type === 'seed')) {
      throw new ApiFail({ error: 'bad_params', message: `Параметр «${req.vary.param}» нельзя сравнивать.` })
    }
    if (req.vary.values.length < 1) throw new ApiFail({ error: 'bad_params', message: 'Для сравнения нужно хотя бы одно значение.' })
    return req.vary
  }

  /** Файл, который сделал сам прогон: в придуманном дереве папок его нет, а брать его в работу дальше можно, как любой. */
  const madeAt = (root: string, path: string) => {
    for (const rec of recs.values()) for (const s of rec.steps) if (s.result?.path === path && (s.result.root ?? 'outputs') === root) return s.result
    return null
  }
  const fileUrl = (root: string, path: string) => madeAt(root, path)?.url ?? fsm.thumbUrl(root, path)

  /** Как сервер: `fs:`-вход — файл из белого списка или папка, которая раскрывается в свои файлы (не больше 500). */
  function expandFs(items: Array<string | number>): Array<string | number> {
    const out: Array<string | number> = []
    for (const it of items) {
      if (!isFsItem(it)) { out.push(it); continue }
      const body = it.slice(3)
      const i = body.indexOf('/')
      if (i <= 0) throw new ApiFail({ error: 'bad_params', message: `«${it}»: нужен вид fs:<корень>/<путь>.` })
      const root = body.slice(0, i)
      const path = body.slice(i + 1)
      if (!fsm.has(root)) throw new ApiFail({ error: 'bad_params', message: `Нет корня «${root}».` })
      if (madeAt(root, path)) { out.push(it); continue }
      fsm.list(root, path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') // те же отказы, что у списка: «..», скрытое
      const st = fsm.stat(root, path)
      if (!st) throw new ApiFail({ error: 'bad_params', message: `«${it}»: файла или папки нет.` })
      if (st.kind !== 'dir') { out.push(it); continue }
      const names = fsm.files(root, path)
      if (!names.length) throw new ApiFail({ error: 'bad_params', message: `В папке «${it}» нет картинок и видео.` })
      if (names.length > 500) throw new ApiFail({ error: 'bad_params', message: `В папке «${it}» больше 500 файлов. Выбери часть.` })
      for (const n of names) out.push(`fs:${root}/${path ? `${path}/` : ''}${n}`)
    }
    return out
  }

  /** save.root: только существующий корень с записью (docs/contract.md, «Папки и файлы»). */
  function checkSaveRoot(req: NewRun) {
    const root = req.save?.root
    if (root === undefined) return
    if (!fsm.has(root)) throw new ApiFail({ error: 'bad_params', message: `save.root: нет корня «${root}».` })
    if (!fsm.writable(root)) throw new ApiFail({ error: 'bad_params', message: `save.root: корень «${root}» только для чтения — писать туда нельзя.` })
  }

  function itemsOf(req: NewRun, p: Pipeline): Array<string | number> {
    if (req.items && req.items.length) return expandFs(req.items)
    if (p.each?.param === 'seed') return [Number(req.params.seed ?? 42)]
    return [0]
  }

  function quoteOf(req: NewRun): Quote {
    const p = pipelineOf(req.pipelineId)
    const items = itemsOf(req, p)
    if (p.each && items.length > p.each.max) {
      throw new ApiFail({ error: 'bad_params', message: `Слишком много значений: у этого пайплайна не больше ${p.each.max}.` })
    }
    if (req.params.preset !== undefined && !p.presets?.some((x) => x.id === req.params.preset)) {
      throw new ApiFail({ error: 'bad_params', message: `Нет стиля «${req.params.preset}» у пайплайна «${p.title}».` })
    }
    checkLoras(req, p)
    checkFiles(req, p)
    checkNodes(req, p)
    checkSaveRoot(req)
    const steps = items.length * (varyOf(req, p)?.values.length ?? 1)
    const seconds = steps * p.estSeconds
    return { credits: seconds, seconds, wallSeconds: seconds, steps, basis: 'manifest', samples: 0, paramsHash: paramsHash({ ...req, items }), budget: req.budgetCredits ?? DEFAULT_BUDGET }
  }

  function renumber() {
    // Место в очереди: идущий прогон — 1-й, дальше по времени постановки (как на макете в docs/ui.md).
    const running = [...recs.values()].filter((r) => (r.run.status === 'running' || r.run.status === 'cancelling') && !parked.has(r.run.id)).length
    const queued = [...recs.values()].filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt))
    queued.forEach((r, i) => { r.run.position = running + i + 1 })
    for (const r of recs.values()) if (r.run.status !== 'queued') r.run.position = null
    // Пока ComfyUI не готов, у ждущего прогона причина — про карту, а не про очередь (как у настоящего сервера).
    const holdWhy = ex.state === 'held' ? `пауза до ${new Date(ex.holdUntil!).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}` : ex.state === 'sleeping' || ex.state === 'starting' || ex.state === 'failed' ? `жду ComfyUI: ${REASONS[ex.state]}` : null
    for (const r of recs.values()) r.run.reason = r.run.status !== 'queued' ? null : holdWhy ?? (r.run.position! > 1 ? `жду очереди: впереди ${r.run.position! - 1}` : 'следующий в очереди')
  }

  function makeRec(pipelineId: string, params: Run['params'], items: Array<string | number>, createdAt: number, status: Run['status'], vary: Vary | null = null, save: SaveOptions | null = null, at: Date = new Date(now())): Rec {
    const id = `run_${hex(8)}`
    const p = pipelineOf(pipelineId)
    const run: Run = {
      id, pipelineId, status, params, items, vary, save, itemNames: Object.fromEntries(items.filter((i): i is string => typeof i === 'string').map((i) => [i, itemBase(i)])), loras: [], nodes: {}, steps: items.length * (vary?.values.length ?? 1), doneSteps: 0, budgetCredits: DEFAULT_BUDGET, spentCredits: 0, pauseSeconds: 0,
      attempt: 0, reclaims: 0, cancelRequested: false, error: null, position: null, reason: null, createdAt: iso(createdAt), updatedAt: iso(createdAt),
    }
    const total = Math.min(8, Math.max(3, Math.round(p.estSeconds / 8)))
    // Имена считаем сразу, при постановке: так «Получится» и итог совпадают, а занятые имена видны следующему прогону.
    const plan = planNames({ req: { pipelineId, params, items, vary: vary ?? undefined, save: save ?? undefined }, pipeline: p, taken: takenPaths, now: at, run: id.slice(4, 10), items })
    plan.files.forEach((f) => takenPaths.add(f.path))
    const rec: Rec = { run, steps: stepsFor(id, items, createdAt, vary), events: [], progress: 0, ticksLeft: total, ticksTotal: total, chaosRolled: new Set(), unknownTicks: 0, paths: plan.files.map((f) => f.path), skips: new Set(plan.files.flatMap((f, i) => (f.skip ? [i + 1] : []))) }
    recs.set(id, rec)
    return rec
  }

  function seedData() {
    const t = now()
    const min = 60_000
    // Идёт: апскейл двух файлов на четырёх моделях, готово 3 из 8 — в ленте видно, как заполняются превью.
    const UP_MODELS = ['4x-UltraSharp.pth', '4x_NMKD-Siax_200k.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth']
    const r1 = makeRec('upscale', {}, ['fractal.png', 'chart.png'], t - 2 * min, 'running', { param: 'model', values: UP_MODELS })
    r1.run.attempt = 1
    emit(r1, 'run.queued', {}, t - 2 * min)
    emit(r1, 'run.claimed', { worker: 'w1' }, t - 2 * min + 1000)
    r1.steps.slice(0, 3).forEach((st, i) => {
      st.status = 'succeeded'; st.providerJobId = `cf-${hex(6)}`
      st.result = resultFor(r1, st)
      r1.run.spentCredits += st.result.gpuSeconds
      emit(r1, 'step.submitted', { seq: st.seq }, t - 2 * min + 2000 + i * 9000)
      emit(r1, 'step.succeeded', { seq: st.seq, seconds: st.result.gpuSeconds }, t - 2 * min + 9000 + i * 9000)
    })
    const s4 = r1.steps[3]!
    s4.status = 'submitted'; s4.providerJobId = `cf-${hex(6)}`
    emit(r1, 'step.submitted', { seq: 4 }, t - 20_000)
    r1.progress = 33; r1.ticksLeft = 2; r1.ticksTotal = 3
    r1.chaosRolled.add(4)

    // В очереди: баннер, 1 сид — и товар в сцене, 8 сидов, ждёт согласия (400 с при лимите 300).
    const r2 = makeRec('brand-banner', { image1: 'sneaker.png', prompt: 'тёплый свет, ткань, место сверху под заголовок', width: 1024, height: 1280 }, [42], t - 4 * min, 'queued')
    emit(r2, 'run.queued', {}, t - 4 * min)
    const r3 = makeRec('product-scene', { image: 'jar.png', prompt: 'белый мрамор, вода, мягкий утренний свет', width: 1024, height: 1280 }, [1, 2, 3, 4, 5, 6, 7, 8], t - 2 * min, 'waiting_approval')
    emit(r3, 'run.queued', {}, t - 2 * min)
    emit(r3, 'run.waiting_approval', { credits: 400, budget: DEFAULT_BUDGET, spent: 0, reason: 'оценка выше лимита', paramsHash: hashOf(r3.run) }, t - 2 * min + 500)

    // Закончены: удачный, упавший, остановленный.
    const r4 = makeRec('product-scene', { image: 'bottle.png', prompt: 'шёлк, тёплый свет', width: 1024, height: 1280 }, [11, 12, 13], t - 55 * min, 'succeeded')
    r4.run.attempt = 2
    emit(r4, 'run.queued', {}, t - 55 * min)
    emit(r4, 'run.claimed', { worker: 'w1' }, t - 55 * min + 1000)
    r4.steps.forEach((s, i) => {
      s.status = 'succeeded'; s.providerJobId = `cf-${hex(6)}`
      s.result = placeholderMedia(placeholder(`сид ${s.item}`), 47 + i * 3)
      r4.run.spentCredits += s.result.gpuSeconds
      emit(r4, 'step.submitted', { seq: s.seq }, t - 54 * min + i * 55_000)
      if (i === 1) emit(r4, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' }, t - 54 * min + i * 55_000 + 20_000)
      emit(r4, 'step.succeeded', { seq: s.seq, seconds: s.result.seconds }, t - 54 * min + i * 55_000 + 48_000)
    })
    emit(r4, 'run.succeeded', {}, t - 51 * min)
    const r5 = makeRec('brand-banner', { image1: 'cream.png', prompt: 'травы, тёмный камень', width: 1024, height: 1280 }, [7], t - 90 * min, 'failed')
    r5.run.error = 'нет файла модели: loras/qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors'
    r5.run.attempt = 1
    r5.steps[0]!.status = 'failed'; r5.steps[0]!.error = r5.run.error; r5.steps[0]!.failure = 'graph_rejected'
    emit(r5, 'run.queued', {}, t - 90 * min)
    emit(r5, 'run.claimed', { worker: 'w1' }, t - 90 * min + 1000)
    emit(r5, 'step.failed', { seq: 1, error: r5.run.error }, t - 90 * min + 3000)
    emit(r5, 'run.failed', { error: r5.run.error }, t - 90 * min + 3500)
    const r6 = makeRec('upscale', { model: '4xLSDIR.pth' }, ['a.png', 'b.png', 'c.png', 'd.png'], t - 130 * min, 'cancelled')
    r6.run.attempt = 1
    r6.steps[0]!.status = 'succeeded'; r6.steps[0]!.result = placeholderMedia(placeholder('a.png'), 6); r6.run.spentCredits = 6
    r6.steps.slice(1).forEach((s) => { s.status = 'cancelled' })
    emit(r6, 'run.queued', {}, t - 130 * min)
    emit(r6, 'run.claimed', {}, t - 130 * min + 1000)
    emit(r6, 'run.cancel_requested', {}, t - 129 * min)
    emit(r6, 'run.cancelled', { spent: 6 }, t - 129 * min + 3000)

    // Состояния настоящего движка (docs/ui.md): всегда на виду, не по случаю. Воркер их не трогает.
    // 1) Некому взять: в очереди давно, воркер не запущен. Причину кладём в `error` — отдельного поля в Run нет.
    const r7 = makeRec('upscale', { model: '4x-UltraSharp.pth' }, ['x1.png', 'x2.png'], t - 20 * min, 'queued')
    r7.run.error = 'обработчик выключен'
    emit(r7, 'run.queued', {}, t - 20 * min)
    parked.add(r7.run.id)
    // 2) Шаг unknown: ответ потерялся, сверка не помогла.
    const r8 = makeRec('product-scene', { image: 'tube.png', prompt: 'камень, вода, холодный свет', width: 1024, height: 1280 }, [21, 22, 23], t - 6 * min, 'failed')
    r8.run.attempt = 2
    emit(r8, 'run.queued', {}, t - 6 * min)
    emit(r8, 'run.claimed', { worker: 'w1' }, t - 6 * min + 1000)
    const a = r8.steps[0]!
    a.status = 'succeeded'; a.providerJobId = `cf-${hex(6)}`; a.result = placeholderMedia(placeholder('сид 21'), 49); r8.run.spentCredits = 49
    emit(r8, 'step.submitted', { seq: 1 }, t - 6 * min + 2000)
    emit(r8, 'step.succeeded', { seq: 1, seconds: 49 }, t - 5 * min)
    emit(r8, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' }, t - 4 * min)
    r8.steps[1]!.status = 'unknown'; r8.steps[1]!.failure = 'outcome_unknown'; r8.steps[1]!.providerJobId = `cf-${hex(6)}`
    emit(r8, 'step.submitted', { seq: 2 }, t - 4 * min + 5000)
    emit(r8, 'step.unknown', { seq: 2, reason: 'ответ провайдера потерялся, сверка не нашла задачу' }, t - 3 * min)
    // Карта одна — активный прогон один: прогон с неизвестным шагом остановлен до ручной проверки, а не «идёт».
    r8.run.error = 'исход одной картинки неизвестен — нужна ручная проверка'
    emit(r8, 'run.failed', { error: r8.run.error }, t - 2 * min)
    // 3) Готово частично: 4 из 5, один шаг упал.
    const r9 = makeRec('upscale', { model: '4xLSDIR.pth' }, ['p1.png', 'p2.png', 'p3.png', 'p4.png', 'p5.png'], t - 25 * min, 'failed')
    r9.run.attempt = 1; r9.run.error = 'одна картинка не получилась: файл повреждён'
    emit(r9, 'run.queued', {}, t - 25 * min)
    emit(r9, 'run.claimed', {}, t - 25 * min + 1000)
    r9.steps.forEach((s, i) => {
      s.providerJobId = `cf-${hex(6)}`
      emit(r9, 'step.submitted', { seq: s.seq }, t - 24 * min + i * 8000)
      if (i === 2) { s.status = 'failed'; s.failure = 'execution_error'; s.error = 'ComfyUI: файл повреждён, не открывается как картинка'; emit(r9, 'step.failed', { seq: 3, error: s.error, failure: s.failure, gpuSeconds: 1 }, t - 24 * min + i * 8000 + 3000) }
      else { s.status = 'succeeded'; s.result = placeholderMedia(placeholder(String(s.item)), 6); r9.run.spentCredits += 6; emit(r9, 'step.succeeded', { seq: s.seq, seconds: 6 }, t - 24 * min + i * 8000 + 6000) }
    })
    emit(r9, 'run.failed', { error: r9.run.error }, t - 23 * min)

    // Готовые сравнения: картинки (2 файла × 4 модели) и видео (1 ролик × 2 модели) — материал для окна сравнения.
    for (const n of ['fractal', 'chart']) {
      const m = demoInput(`${n}-orig.png`)!
      uploads.set(`${n}.png`, { ...m, name: `${n}.png`, original: `${n}.png`, url: `/demo/${n}-orig.png`, bytes: m.bytes! })
    }
    const pm = demoInput('portrait-orig.jpg')!
    uploads.set('portrait.png', { ...pm, name: 'portrait.png', original: 'portrait.png', url: '/demo/portrait-orig.jpg', bytes: pm.bytes! })
    const vm = demoInput('clip-orig.mp4')!
    uploads.set('clip.mp4', { ...vm, name: 'clip.mp4', original: 'clip.mp4', url: '/demo/clip-orig.mp4', bytes: vm.bytes! })
    const finished = (pid: string, items: string[], vary: Vary, at: number) => {
      const r = makeRec(pid, {}, items, at, 'succeeded', vary)
      r.run.attempt = 1
      emit(r, 'run.queued', {}, at)
      emit(r, 'run.claimed', { worker: 'w1' }, at + 1000)
      r.steps.forEach((st, i) => {
        st.status = 'succeeded'; st.providerJobId = `cf-${hex(6)}`
        const res = resultFor(r, st)
        st.result = res
        r.run.spentCredits += res.gpuSeconds
        emit(r, 'step.submitted', { seq: st.seq }, at + 2000 + i * 12_000)
        emit(r, 'step.succeeded', { seq: st.seq, seconds: res.seconds }, at + 10_000 + i * 12_000)
      })
      emit(r, 'run.succeeded', {}, at + 12_000 * r.steps.length)
    }
    const models = ['4x-UltraSharp.pth', '4x_NMKD-Siax_200k.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth'] // апскейлеры теперь берутся с диска, не из options
    finished('upscale', ['fractal.png', 'chart.png'], { param: 'model', values: models }, t - 12 * min)
    finished('style-edit', ['portrait.png'], { param: 'preset', values: ['photo', 'anime', '3d', 'oil', 'watercolor', 'comic', 'cyberpunk', 'sketch'] }, t - 20 * min)
    // Две картинки уже отмечены как лучшие — звёзды и «только отмеченные» видно сразу.
    for (const st of [...recs.values()].find((r) => r.run.pipelineId === 'style-edit' && r.run.status === 'succeeded')!.steps.filter((x) => [2, 5].includes(x.seq))) st.starred = true
    finished('upscale-video', ['clip.mp4'], { param: 'model', values: ['RealESRGAN_x2plus.pth', '4x-UltraSharp.pth'] }, t - 8 * min)
    // Тот же ролик, прогнанный вчера другой моделью: окно «по файлу» показывает результаты из двух разных прогонов.
    const old = makeRec('upscale-video', { model: '4x_NMKD-Siax_200k.pth' }, ['clip.mp4'], t - 26 * 60 * min, 'succeeded', null, null, new Date(t - 26 * 60 * min))
    old.run.attempt = 1
    emit(old, 'run.queued', {}, t - 26 * 60 * min)
    emit(old, 'run.claimed', { worker: 'w1' }, t - 26 * 60 * min + 1000)
    const os = old.steps[0]!
    os.status = 'succeeded'; os.providerJobId = `cf-${hex(6)}`; os.result = resultFor(old, os); old.run.spentCredits = os.result.gpuSeconds
    emit(old, 'step.succeeded', { seq: 1, seconds: os.result.gpuSeconds }, t - 26 * 60 * min + 60_000)
    emit(old, 'run.succeeded', {}, t - 26 * 60 * min + 61_000)
    // Шаг 9б: строки текста на входе, звук и текст на выходе — плеер и текст прямо в ленте.
    const lines = (pid: string, items: string[], at: number, result: (i: number) => Omit<NonNullable<Step['result']>, 'path'>) => {
      const r = makeRec(pid, {}, items, at, 'succeeded')
      r.run.attempt = 1
      emit(r, 'run.queued', {}, at)
      r.steps.forEach((st, i) => {
        st.status = 'succeeded'; st.providerJobId = `cmd:${st.idempotencyKey}:1`
        st.result = { ...result(i), path: r.paths[i] ?? '' }
        r.run.spentCredits += st.result.gpuSeconds
        emit(r, 'step.succeeded', { seq: st.seq, gpuSeconds: st.result.gpuSeconds }, at + 4000 * (i + 1))
      })
      emit(r, 'run.succeeded', {}, at + 4000 * (items.length + 1))
    }
    const SOUNDS = [[1.6, 12_878], [1.9, 15_278], [2.2, 17_678]] as const // длина и вес файлов /demo/voice-N.wav
    lines('demo-voice', ['Очередь держит одну карту.', 'Каждая строка — свой шаг и свой файл.', 'Готовое не считается дважды, даже если воркер упал.'], t - 3 * min,
      (i) => ({ url: `/demo/voice-${i + 1}.wav`, gpuSeconds: 3 + i, kind: 'audio', width: null, height: null, seconds: SOUNDS[i]![0], bytes: SOUNDS[i]![1] }))
    const ANSWERS = ['Очередь держит одну видеокарту: прогоны ждут своей очереди, а не дерутся за память.', 'Шаг — одна строка. Упала строка — повторяется только она, готовые не считаются дважды.']
    lines('demo-answers', ['Зачем очередь к одной карте?', 'Что будет, если упадёт одна строка?'], t - 4 * min,
      (i) => ({ url: `/demo/answer-${i + 1}.txt`, gpuSeconds: 6, kind: 'text', width: null, height: null, seconds: null, bytes: new TextEncoder().encode(ANSWERS[i]!).length, text: ANSWERS[i]! }))
    // Результаты без настоящих файлов тоже получают путь — тот, что посчитан при постановке.
    for (const r of recs.values()) for (const st of r.steps) if (st.result && !st.result.path) st.result.path = r.paths[st.seq - 1] ?? ''
    renumber()
  }

  function finalizeCancel(rec: Rec) {
    for (const s of rec.steps) if (s.status !== 'succeeded' && s.status !== 'failed') { s.status = 'cancelled'; s.updatedAt = iso() }
    rec.run.status = 'cancelled'
    touch(rec)
    emit(rec, 'run.cancelled', { spent: Math.round(rec.run.spentCredits) })
  }

  function tick() {
    // «Если не запущен даже комфи — чтобы запускался»: работа в очереди будит спящий ComfyUI (в настоящей sepia это делает gate).
    if (ex.state === 'sleeping' && [...recs.values()].some((r) => r.run.status === 'queued' && !parked.has(r.run.id))) { setEx('starting'); ex.startsAt = now() + 4000 }
    if (ex.state === 'starting' && ex.startsAt != null && now() >= ex.startsAt) { setEx('ready'); ex.startsAt = null }
    for (const rec of recs.values()) if (rec.run.status === 'cancelling') finalizeCancel(rec)

    let active = [...recs.values()].find((r) => r.run.status === 'running' && !parked.has(r.run.id))
    if (!active && (ex.state === 'ready' || ex.state === 'external')) {
      active = [...recs.values()].filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt))[0]
      if (active) {
        active.run.status = 'running'
        active.run.attempt += 1
        touch(active)
        emit(active, 'run.claimed', { worker: 'w1' })
      }
    }
    if (active) advance(active)
    renumber()
    flush()
  }

  /**
   * Результат шага. Для апскейла по знакомым файлам (fractal, chart, clip) — настоящие демо-файлы из public/demo,
   * разные у каждой модели; для остального — картинка-заглушка.
   */
  function resultFor(rec: Rec, step: Step): NonNullable<Step['result']> {
    const p = pipelineOf(rec.run.pipelineId)
    const model = String(step.variant ?? rec.run.params.preset ?? rec.run.params.model ?? '').replace(/\.pth$/, '')
    const base = itemBase(step.item ?? '').replace(/\.[a-z0-9]+$/i, '')
    const ext = p.kind === 'video' ? 'mp4' : 'jpg'
    const file = `${base}-${model}.${ext}`
    const m = demoMedia(file)
    if (m) return { ...m, url: `/demo/${file}`, path: rec.paths[step.seq - 1] ?? '', gpuSeconds: (ext === 'mp4' ? DEMO_GPU_SECONDS_VIDEO : DEMO_GPU_SECONDS)[model] ?? p.estSeconds }
    const label = typeof step.item === 'number' && p.each?.param === 'seed' ? `сид ${step.item}` : itemBase(step.item ?? '')
    return { ...placeholderMedia(placeholder(step.variant != null ? `${label} · ${model}` : label), p.estSeconds), path: rec.paths[step.seq - 1] ?? '' }
  }

  function advance(rec: Rec) {
    const step = rec.steps.find((s) => s.status !== 'succeeded' && s.status !== 'skipped')
    if (!step) {
      rec.run.status = 'succeeded'; touch(rec); emit(rec, 'run.succeeded'); return
    }
    const p = pipelineOf(rec.run.pipelineId)
    step.updatedAt = iso(); touch(rec)
    if (step.status === 'pending' && rec.skips.has(step.seq)) {
      const reason = `имя «${(rec.paths[step.seq - 1] ?? '').split('/').pop()}» уже занято, а в запросе save.onTaken = skip`
      step.status = 'skipped'; step.error = reason
      emit(rec, 'step.skipped', { seq: step.seq, reason })
      if (rec.steps.every((s) => s.status === 'succeeded' || s.status === 'skipped')) { rec.run.status = 'succeeded'; emit(rec, 'run.succeeded') }
      return
    }
    if (step.status === 'pending') {
      step.status = 'submitted'; step.providerJobId = `cf-${hex(6)}`
      rec.progress = 0; rec.ticksLeft = rec.ticksTotal
      emit(rec, 'step.submitted', { seq: step.seq, providerJobId: step.providerJobId })
      return
    }
    if (step.status === 'unknown') {
      // Сверка: спросили провайдера, задача у него есть — продолжаем ждать её, заново НЕ отправляем.
      if (--rec.unknownTicks > 0) return
      step.status = 'submitted'; step.failure = null
      emit(rec, 'step.reconciled', { seq: step.seq, found: true })
      return
    }
    if (step.status !== 'submitted') return
    if (!rec.chaosRolled.has(step.seq)) {
      rec.chaosRolled.add(step.seq)
      const r = rng()
      if (r < chaos.died) {
        rec.run.attempt += 1
        emit(rec, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' })
      } else if (r < chaos.died + chaos.unknown) {
        step.status = 'unknown'; step.failure = 'outcome_unknown'; rec.unknownTicks = 3
        emit(rec, 'step.unknown', { seq: step.seq, reason: 'ответ провайдера потерялся' })
        return
      }
    }
    rec.ticksLeft -= 1
    rec.progress = Math.round(100 * (1 - Math.max(0, rec.ticksLeft) / rec.ticksTotal))
    rec.run.spentCredits += p.estSeconds / rec.ticksTotal
    if (rec.ticksLeft > 0) { emit(rec, 'step.progress', { seq: step.seq, progress: rec.progress }); return }
    step.status = 'succeeded'
    step.result = resultFor(rec, step)
    emit(rec, 'step.succeeded', { seq: step.seq, seconds: p.estSeconds })
    if (rec.steps.every((s) => s.status === 'succeeded' || s.status === 'skipped')) {
      rec.run.status = 'succeeded'; emit(rec, 'run.succeeded')
    }
  }

  const copy = <T,>(x: T): T => structuredClone(x)
  /** Ошибка имён → тело контракта `bad_params`: сообщение по-русски, с названием поля в начале («Папка: …»). */
  const toApiFail = (e: unknown) => (e instanceof NamingError ? new ApiFail({ error: 'bad_params', message: e.message }) : e)
  const get = (id: string) => {
    const r = recs.get(id)
    if (!r) throw new ApiFail({ error: 'not_found', message: `Прогона ${id} нет.` })
    return r
  }

  if (opts.seedData !== false) seedData()
  let timer: ReturnType<typeof setInterval> | undefined
  let dropper: ReturnType<typeof setInterval> | undefined
  const setStreamUp = (up: boolean) => {
    streamUp = up
    for (const s of subs) s.onState?.(up ? 'open' : 'reconnecting')
    if (up) flush()
  }
  if (opts.autoTickMs) timer = setInterval(tick, opts.autoTickMs)
  if (opts.dropEveryMs) {
    dropper = setInterval(() => {
      if (subs.size === 0) return
      setStreamUp(false)
      setTimeout(() => setStreamUp(true), 3500)
    }, opts.dropEveryMs)
  }

  return {
    tick,
    setStreamUp,
    originalUrl: (name) => uploads.get(name)?.url ?? (isFsItem(name) ? fileUrl(name.slice(3).split('/')[0]!, name.slice(3).split('/').slice(1).join('/')) : placeholder(name)),
    fsThumbUrl: fileUrl,
    stop() { if (timer) clearInterval(timer); if (dropper) clearInterval(dropper) },

    async health() { return { ok: true as const, version: 'mock', db: 'up' as const } },

    async executor() {
      if (ex.state === 'starting' && ex.startsAt != null && now() >= ex.startsAt) { setEx('ready'); ex.startsAt = null }
      if (ex.state === 'held' && ex.holdUntil && Date.parse(ex.holdUntil) <= now()) { setEx('sleeping'); ex.holdUntil = null; ex.desired = 'auto' }
      return exView()
    },
    async setDesired(desired) {
      ex.holdUntil = null; ex.desired = 'auto'
      if (desired === 'up' && (ex.state === 'sleeping' || ex.state === 'failed' || ex.state === 'held')) { setEx('starting'); ex.startsAt = now() + 4000 }
      if (desired === 'auto' && ex.state === 'held') setEx('sleeping')
      return exView()
    },
    async setHold(until) {
      if (until) { ex.holdUntil = until; ex.desired = 'hold'; setEx('held') } else { ex.holdUntil = null; ex.desired = 'auto'; if (ex.state === 'held') setEx('sleeping') }
      return exView()
    },
    async comfyQueue(): Promise<ComfyQueue> {
      const list = [...recs.values()]
      const mine = (r: Rec, status: ComfyJob['status'], i: number): ComfyJob => ({ id: `${r.run.id}-${i}`, status, source: 'sepia', createdAt: r.run.createdAt, runId: r.run.id, seq: Math.min(r.run.doneSteps + 1, r.steps.length) })
      const running: ComfyJob[] = ex.state === 'ready' || ex.state === 'external'
        ? list.filter((r) => r.run.status === 'running' && !parked.has(r.run.id)).map((r, i) => {
          const max = 20; const value = Math.floor((now() / 1000) % max)
          return { ...mine(r, 'running', i), progress: { value, max, percent: Math.round((value / max) * 100) } }
        })
        : []
      if (ex.state === 'external' && !running.length) running.push({ id: 'foreign-1', status: 'running', source: 'чужая', createdAt: new Date(now() - 90_000).toISOString() })
      const pending: ComfyJob[] = list.filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt)).map((r, i) => mine(r, 'pending', i))
      if (ex.state === 'ready' || ex.state === 'external') pending.splice(Math.min(1, pending.length), 0, { id: 'foreign-2', status: 'pending', source: 'чужая', createdAt: new Date(now() - 30_000).toISOString() })
      return { state: ex.state, at: new Date(now()).toISOString(), running, pending: ex.state === 'ready' || ex.state === 'external' ? pending : [] }
    },

    async gpu(): Promise<GpuStatus> {
      const list = [...recs.values()]
      const running = list.filter((r) => (r.run.status === 'running' || r.run.status === 'cancelling') && !parked.has(r.run.id)).length
      const pending = list.filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).length
      return {
        comfy: 'up', device: 'RTX 5060 Ti', vramTotalMb: 16384,
        vramFreeMb: running ? 2100 + Math.round(rng() * 300) : 15100,
        queueRunning: running,
        // +1: чужая задача в очереди ComfyUI, которую sepia не трогает (правило 8 контракта).
        queuePending: pending + 1,
      }
    },

    async listPipelines() { return pipelines.map((p) => pipelineOf(p.id)) },
    async getPipeline(id) { return pipelineOf(id) },
    // Та же функция, что у сервера: файлы «с диска» — из списка моделей подделки.
    async listTasks() {
      const disk = Object.fromEntries(diskKinds(pipelines).map((k) => [k, models.filter((m) => m.kind === k).map((m) => ({ ...m }))]))
      return structuredClone(buildTasks(pipelines.map((p) => pipelineOf(p.id)), disk).tasks)
    },

    async upload(file, name): Promise<Upload[]> {
      if (/\.zip$/i.test(name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
        let entries: Record<string, Uint8Array>
        try {
          entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => IMAGE_RE.test(f.name) && !f.name.includes('__MACOSX') })
        } catch {
          throw new ApiFail({ error: 'bad_params', message: 'Не удалось открыть архив. Нужен обычный zip.' })
        }
        const out = Object.entries(entries).map(([path, bytes]): Upload => {
          const base = path.split('/').pop() ?? path
          const u: Upload = { name: base, original: base, bytes: bytes.length, url: blobUrl(new Blob([bytes.slice().buffer], { type: mimeOf(base) })), kind: 'image', width: null, height: null, seconds: null }
          uploads.set(base, u)
          return u
        })
        if (!out.length) throw new ApiFail({ error: 'bad_params', message: 'В архиве нет картинок.' })
        if (out.length > 500) throw new ApiFail({ error: 'bad_params', message: 'В архиве больше 500 файлов. Раздели его на части.' })
        return out
      }
      const isVideo = file.type.startsWith('video/') || VIDEO_RE.test(name)
      if (!isVideo && !file.type.startsWith('image/') && !IMAGE_RE.test(name)) {
        throw new ApiFail({ error: 'bad_params', message: 'Нужна картинка (png, jpg, webp), видео (mp4, mov, webm) или zip с картинками.' })
      }
      const url = blobUrl(file)
      const kind = isVideo ? 'video' : 'image'
      const up: Upload = { name, original: name, bytes: file.size, url, kind, ...(await probeMedia(url, kind)) }
      uploads.set(name, up)
      return [up]
    },

    async quote(req) { return quoteOf(req) },

    async comfyResults(limit = 60, before) {
      // Как у сервера: корень comfy, без папок sepia*, пачки по 30 секунд в одной папке.
      if (!fsm.has('comfy')) return { available: false, batches: [], next: null }
      const all = fsm.walk('comfy').filter((f) => !f.folder.split('/').some((p) => p.toLowerCase().startsWith('sepia'))).sort((a, b) => b.mtime - a.mtime)
      const older = before === undefined ? all : all.filter((f) => f.mtime < Number(before))
      const take = older.slice(0, limit)
      const byFolder = new Map<string, typeof take>()
      for (const f of take) byFolder.set(f.folder, [...(byFolder.get(f.folder) ?? []), f])
      const batches: ComfyBatch[] = []
      for (const [folder, list] of byFolder) {
        let cur: typeof take = []
        const flush = () => { if (cur.length) batches.push({ id: `comfy:${folder}:${cur[cur.length - 1]!.mtime}`, folder, at: new Date(cur[0]!.mtime).toISOString(), items: cur.map((f) => ({ fsItem: `fs:comfy/${f.path}`, name: f.name, folder, mtime: new Date(f.mtime).toISOString(), size: f.size, kind: f.kind, width: 1024, height: 1024, thumb: fsm.thumbUrl('comfy', f.path), file: fsm.thumbUrl('comfy', f.path) })) }); cur = [] }
        for (const f of list) { if (cur.length && cur[cur.length - 1]!.mtime - f.mtime > 30_000) flush(); cur.push(f) }
        flush()
      }
      batches.sort((a, b) => b.at.localeCompare(a.at))
      return { available: true, batches, next: older.length > take.length ? String(take[take.length - 1]!.mtime) : null }
    },
    async comfyMeta(item) {
      // Подделка: у файла с чётным номером граф есть, у остальных нет — видны оба вида ответа.
      const n = Number(/(\d+)\D*$/.exec(item.replace(/\.[a-z0-9]+$/i, ''))?.[1] ?? 0)
      return n % 2 === 0 ? { hasGraph: true, model: 'juggernautXL_v9.safetensors', loras: [{ name: 'detail-tweaker-xl.safetensors', strength: 0.7 }], seed: 48_021_977 + n, steps: 28 } : { hasGraph: false }
    },
    async fsRoots() { return fsm.roots() },
    async fsList(root, path, sort) { return fsm.list(root, path, sort) },
    async fsMkdir(root, path) { fsm.mkdir(root, path) },
    async listPlaces() {
      // Недавние — из save прошлых прогонов, как у сервера: свежие сверху, без самого корня и без корней только для чтения.
      const seen = new Set<string>()
      const recent = [...recs.values()]
        .filter((r) => r.run.save?.dir && fsm.writable(r.run.save.root ?? 'outputs'))
        .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt))
        .flatMap((r) => {
          const key = `${r.run.save!.root ?? 'outputs'}:${r.run.save!.dir}`
          if (seen.has(key)) return []
          seen.add(key)
          return [{ root: r.run.save!.root ?? 'outputs', path: r.run.save!.dir!, usedAt: r.run.createdAt }]
        })
        .slice(0, 8)
      return fsm.places(recent)
    },
    async addPlace(root, path, label) { return fsm.addPlace(root, path, label) },
    async deletePlace(id) { fsm.deletePlace(id) },

    async listOutputDirs() { return { root: ROOT, dirs: OUTPUT_DIRS.slice() } },

    async planOutputs(req): Promise<OutputPlan> {
      const p = pipelineOf(req.pipelineId)
      const items = itemsOf(req, p)
      checkSaveRoot(req)
      varyOf(req, p)
      try {
        const r = planNames({ req, pipeline: p, taken: takenPaths, now: new Date(now()), run: paramsHash({ ...req, items }).slice(0, 6), items })
        return { root: req.save?.root && req.save.root !== 'outputs' ? `${fsm.roots().find((x) => x.id === req.save!.root)?.label ?? req.save.root}` : ROOT, rootId: req.save?.root ?? 'outputs', files: r.files, warnings: r.warnings }
      } catch (e) { throw toApiFail(e) }
    },

    /** Лента главного экрана: последние прогоны с шагами (без событий), свежие сверху; идущие и в очереди — тоже. */
    async recentRuns(limit = 20): Promise<RunDetail[]> {
      return [...recs.values()]
        .filter((r) => !hidden.has(r.run.id))
        .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt))
        .slice(0, limit)
        .map((r) => copy({ run: view(r), steps: r.steps, events: [] }))
    },

    async listLoras(family) { return loras.filter((l) => !family || l.family === family).map((l) => ({ ...l })) },

    async getNodes(pipelineId, all = false) {
      pipelineOf(pipelineId)
      return structuredClone(mockNodes(pipelineId, all))
    },

    async listModels(kind?: ModelKind, family?: string) { return models.filter((m) => (!kind || m.kind === kind) && (family === undefined || m.family === family)).map((m) => ({ ...m })) },

    async setModelFamily(kind, name, family) {
      const m = models.find((x) => x.kind === kind && x.name === name)
      if (!m) throw new ApiFail({ error: 'not_found', message: `Нет модели «${name}» вида «${kind}».` })
      if (family !== null && !pipelines.some((p) => p.lora?.family === family || p.params.some((q) => q.family === family))) throw new ApiFail({ error: 'bad_params', message: `Семейство «${family}» не объявлено ни одним пайплайном.` })
      const folder = name.includes('/') ? name.split('/')[0]! : null
      const byName = folder ? null : familyFromName(name)
      if (family === null) { m.family = folder ?? byName; m.familySource = folder ? 'folder' : byName ? 'name' : null } else { m.family = family; m.familySource = 'manual' }
      return { ...m }
    },

    async loraFamilies() {
      const labels: Record<string, string> = { qwen: 'Qwen', krea2: 'Krea 2' }
      return [...new Set(pipelines.map((p) => p.lora?.family).filter((f): f is string => !!f))].sort().map((id) => ({ id, label: labels[id] ?? id }))
    },

    async setLoraFamily(name, family) {
      const f = loras.find((l) => l.name === name)
      if (!f) throw new ApiFail({ error: 'not_found', message: `Нет LoRA «${name}».` })
      if (family !== null && !pipelines.some((p) => p.lora?.family === family)) throw new ApiFail({ error: 'bad_params', message: `Семейство «${family}» не объявлено ни одним пайплайном.` })
      const folder = name.includes('/') ? name.split('/')[0]! : ''
      if (family === null) { f.family = folder; f.familySource = 'folder' } else { f.family = family; f.familySource = 'manual' }
      return { ...f }
    },

    async uploadLora(file, name, family): Promise<LoraFile> {
      if (!/\.safetensors$/i.test(name)) throw new ApiFail({ error: 'bad_params', message: 'Принимаются только файлы .safetensors: файлы .ckpt и .pt при загрузке могут выполнить чужой код.' })
      if (loras.some((l) => l.name === `${family}/${name}`)) throw new ApiFail({ error: 'bad_params', message: 'Такая LoRA уже есть.' })
      // «Загрузка»: ход идёт за полторы секунды, чтобы полоса была видна.
      for (let i = 1; i <= 10; i++) { useUploadProgress.getState().set(i * 10); await new Promise((r) => setTimeout(r, 150)) }
      useUploadProgress.getState().set(null)
      const f: LoraFile = { name: `${family}/${name}`, family, bytes: file.size, triggers: [], title: null, familySource: 'manual' }
      loras.push(f)
      return { ...f }
    },

    async fetchLora(url, family) {
      if (!/^https:\/\/(huggingface\.co|civitai\.com)\//i.test(url)) throw new ApiFail({ error: 'bad_params', message: 'Ссылка должна вести на Hugging Face или Civitai.' })
      const base = decodeURIComponent(url.split('?')[0]!.split('/').filter(Boolean).pop() ?? 'lora').replace(/\.safetensors$/i, '')
      const name = `${family}/${base}.safetensors`
      // Файл появится в списке через несколько секунд — как при настоящем скачивании.
      setTimeout(() => { if (!loras.some((l) => l.name === name)) loras.push({ name, family, bytes: 210_000_000, triggers: [], title: null, familySource: 'manual' }) }, 7000)
      return { accepted: true as const, name }
    },

    async starStep(runId, seq, starred) {
      const st = get(runId).steps.find((s) => s.seq === seq)
      if (!st) throw new ApiFail({ error: 'not_found', message: 'Такого шага нет.' })
      st.starred = starred
    },

    async hideRun(runId) { get(runId); hidden.add(runId) },

    // В подделке архива нет: ссылка ведёт на демо-файл, чтобы кнопка «Скачать» оставалась обычной ссылкой.
    zipUrl: (runId, starred) => `/demo/portrait-3d.jpg?run=${runId}${starred ? '&starred=1' : ''}`,

    /** Все готовые результаты одного исходника — из любых прогонов и пайплайнов, старые первыми. */
    async resultsFor(item) {
      return [...recs.values()]
        .flatMap((r) => r.steps.filter((st) => st.status === 'succeeded' && st.result && String(st.item) === item).map((st) => ({ run: view(r), step: copy(st) })))
        .sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt) || a.step.seq - b.step.seq)
    },

    async createRun(req) {
      const p = pipelineOf(req.pipelineId)
      const q = quoteOf(req)
      const items = itemsOf(req, p)
      const budget = req.budgetCredits ?? DEFAULT_BUDGET
      const over = q.credits > budget
      let rec: Rec
      try { rec = makeRec(req.pipelineId, req.params, items, now(), over ? 'waiting_approval' : 'queued', varyOf(req, p), req.save ?? null) } catch (e) { throw toApiFail(e) }
      rec.run.loras = req.loras ?? []; rec.run.nodes = req.nodes ?? {}
      rec.run.budgetCredits = budget
      emit(rec, 'run.queued')
      if (over) emit(rec, 'run.waiting_approval', { credits: q.credits, budget, spent: 0, reason: 'оценка выше лимита', paramsHash: hashOf(rec.run) })
      renumber()
      return view(rec)
    },

    async listRuns() {
      return [...recs.values()].filter((r) => !hidden.has(r.run.id)).map(view).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    async getRun(id): Promise<RunDetail> {
      const r = get(id)
      return copy({ run: view(r), steps: r.steps, events: r.events })
    },

    async cancelRun(id) {
      const r = get(id)
      if (['queued', 'running', 'waiting_approval'].includes(r.run.status)) {
        r.run.status = 'cancelling'; r.run.cancelRequested = true; touch(r)
        emit(r, 'run.cancel_requested')
        renumber()
      }
      return view(r)
    },

    async journal(days) {
      // Подделка считает те же числа, что сервер (server/src/journal.ts), по своим прогонам — грубее: без отметок времени
      // «готово» берёт время последнего события.
      const from = days > 0 ? now() - days * 86_400_000 : -Infinity
      const rs = [...recs.values()].filter((r) => Date.parse(r.run.createdAt) >= from)
      const has = (r: Rec, type: string) => r.events.some((e) => e.type === type)
      const done = rs.filter((r) => r.run.status === 'succeeded')
      const stopped = rs.filter((r) => r.run.status === 'cancelled').length
      const flying = rs.filter((r) => r.run.status === 'queued' || r.run.status === 'running' || r.run.status === 'cancelling').length
      const spent = rs.reduce((a, r) => a + r.run.spentCredits, 0)
      const times = done.map((r) => Math.round((Date.parse(r.events.at(-1)?.createdAt ?? r.run.createdAt) - Date.parse(r.run.createdAt)) / 1000)).sort((a, b) => a - b)
      const rank = (p: number) => times[Math.max(0, Math.ceil((p / 100) * times.length) - 1)]!
      const groups = new Map<Failure, FailureRow & { ids: Set<string> }>()
      for (const r of rs) for (const s of r.steps) {
        if (!s.failure) continue
        const g = groups.get(s.failure) ?? { failure: s.failure, steps: 0, runs: 0, gpuSeconds: 0, ids: new Set<string>(), last: { runId: r.run.id, seq: s.seq, error: s.error, at: s.updatedAt } }
        g.steps++; g.ids.add(r.run.id); g.last = { runId: r.run.id, seq: s.seq, error: s.error, at: s.updatedAt }
        groups.set(s.failure, g)
      }
      const pipes = new Map<string, { pipelineId: string; runs: number; gpuSeconds: number }>()
      for (const r of rs) { const p = pipes.get(r.run.pipelineId) ?? { pipelineId: r.run.pipelineId, runs: 0, gpuSeconds: 0 }; p.runs++; p.gpuSeconds += r.run.spentCredits; pipes.set(r.run.pipelineId, p) }
      const denominator = rs.length - stopped - flying
      return {
        days,
        runs: { total: rs.length, succeeded: done.length, failed: rs.filter((r) => r.run.status === 'failed').length, cancelled: stopped, open: flying + rs.filter((r) => r.run.status === 'waiting_approval').length },
        doneShare: denominator > 0 ? done.length / denominator : null,
        counted: denominator,
        gpuSeconds: Math.round(spent),
        costPerDone: done.length ? spent / done.length : null,
        timeToDone: times.length ? { p50: rank(50), p95: rank(95), n: times.length } : null,
        asked: rs.filter((r) => has(r, 'run.waiting_approval') || r.steps.some((s) => s.status === 'unknown')).length,
        resubmitted: 0,
        failures: [...groups.values()].map(({ ids, ...g }) => ({ ...g, runs: ids.size })).sort((a, b) => b.steps - a.steps),
        incidents: { comfyDown: rs.filter((r) => has(r, 'run.waiting_comfy')).length, reclaimed: rs.filter((r) => has(r, 'run.reclaimed')).length, stopped, overBudget: rs.filter((r) => has(r, 'run.waiting_approval')).length },
        pipelines: [...pipes.values()].map((p) => ({ ...p, gpuSeconds: Math.round(p.gpuSeconds) })).sort((a, b) => b.gpuSeconds - a.gpuSeconds),
      }
    },

    async approveRun(id, hash) {
      const r = get(id)
      if (r.run.status !== 'waiting_approval') throw new ApiFail({ error: 'bad_params', message: 'Этому прогону согласие не нужно.' })
      if (hash !== hashOf(r.run)) {
        throw new ApiFail({ error: 'approval_mismatch', message: 'Параметры изменились после согласия. Разреши ещё раз.' })
      }
      r.run.status = 'queued'; touch(r)
      emit(r, 'run.approved', { paramsHash: hash })
      renumber()
      return view(r)
    },

    subscribe(runId, afterId, onEvent, onState) {
      const sub = { runId, lastId: afterId, cb: onEvent, onState }
      subs.add(sub)
      onState?.(streamUp ? 'open' : 'reconnecting')
      queueMicrotask(flush) // догнать пропущенное после afterId
      return () => { subs.delete(sub) }
    },
  }
}
