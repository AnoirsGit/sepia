// Путь (б): картинка для бита `image` из ComfyUI по промпту. Карта нужна только здесь — рендер ролика её не трогает.
// ComfyUI чужой (CLAUDE.md): ставим одну свою задачу, ждём её по номеру, забираем PNG. `/interrupt` и `/free` не
// зовём; не дождались — снимаем только свою задачу через `/api/jobs/{id}/cancel`.
// Видеокарту делят несколько агентов: команду `npm run art` зовут под `flock ~/.cache/gpu.lock`.
import { createHash } from 'node:crypto'

/** Стиль картинок — файл `video/art/style.json`: префикс и суффикс промпта, негатив, модель, размер. */
export interface ArtStyle {
  workflow: string // граф в папке video/art/
  model: string
  steps: number
  cfg: number
  width: number
  height: number
  prefix: string
  suffix: string
  negative: string
  characters: Record<string, string> // герои: `{имя}` в промпте → всегда одно и то же описание, чтобы их узнавали
}

export interface ImageJob {
  prompt: string // содержание сцены по-английски, 1–3 предложения; префикс и суффикс добавит стиль
  seed: number
}

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

/** Подставить вход по заголовку ноды — правило sepia: параметр графа адресуется `_meta.title`, не номером. */
function set(graph: Graph, title: string, input: string, value: unknown) {
  const node = Object.values(graph).find((n) => n._meta?.title === title)
  if (!node) throw new Error(`в графе нет ноды «${title}»`)
  if (!(input in node.inputs)) throw new Error(`у ноды «${title}» нет входа «${input}»`)
  node.inputs[input] = value
}

/** `{имя}` → описание героя из стиля. Неизвестное имя — ошибка: опечатка дала бы картинку с «{tehc}» в промпте. */
export function expandPrompt(prompt: string, style: ArtStyle): string {
  return prompt.replace(/\{([^{}\s]+)\}/g, (_, name: string) => {
    const who = style.characters[name]
    if (who === undefined) throw new Error(`неизвестный герой {${name}}; есть: ${Object.keys(style.characters).join(', ')}`)
    return who
  })
}

// Слова, которыми промпт просит текст в картинке. Генератор пишет его с ошибками, а слова кадра рисует Remotion.
const ASKS_TEXT = /\b(text|word|words|letters?|sign|signage|label|caption|title|poster|headline|logo|says|written)\b/i

/** Замечания к промпту: пусто — можно рисовать. То же правило, что у lantern: в промпте ни кавычек, ни просьб о тексте. */
export function lintPrompt(prompt: string): string[] {
  const issues: string[] = []
  if (/[«»"“”„]/.test(prompt)) issues.push('кавычки: генератор нарисует слово в них буквами — опишите предмет без надписи')
  const asks = prompt.match(ASKS_TEXT)
  if (asks) issues.push(`просьба о тексте («${asks[0]}»): слова кадра рисует Remotion, в картинке их нет`)
  if (/[А-Яа-яЁё]/.test(prompt)) issues.push('промпт пишется по-английски: модель понимает английский лучше')
  return issues
}

/**
 * Ждать, пока очередь ComfyUI опустеет. Там бывают задачи владельца и других агентов: свою ставим только в пустую
 * очередь, чужую не трогаем (`/interrupt`, `/free` — никогда). Возвращает, сколько раз спросили.
 */
export async function waitQueueEmpty(host: string, options: { fetch?: typeof fetch; pollMs?: number; timeoutMs?: number; onWait?: (busy: number) => void } = {}): Promise<number> {
  const f = options.fetch ?? fetch
  const pollMs = options.pollMs ?? 15_000
  const timeoutMs = options.timeoutMs ?? 60 * 60_000
  const started = Date.now()
  for (let asked = 1; ; asked++) {
    const res = await f(`${host}/queue`)
    if (!res.ok) throw new Error(`ComfyUI /queue: HTTP ${res.status}`)
    const q = (await res.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] }
    const busy = (q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0)
    if (busy === 0) return asked
    if (Date.now() - started > timeoutMs) throw new Error(`очередь ComfyUI занята (${busy}) дольше ${Math.round(timeoutMs / 60_000)} мин — чужие задачи не трогаем, попробуйте позже`)
    if (asked === 1) options.onWait?.(busy)
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

/** Граф, готовый к отправке: чистая функция, её проверяет тест. */
export function buildGraph(template: Graph, style: ArtStyle, job: ImageJob, prefix: string): Graph {
  const graph: Graph = structuredClone(template)
  set(graph, 'Model', 'unet_name', style.model)
  set(graph, 'Positive', 'text', [style.prefix, expandPrompt(job.prompt.trim(), style), style.suffix].join(' '))
  set(graph, 'Negative', 'text', style.negative)
  set(graph, 'KSampler', 'seed', job.seed)
  set(graph, 'KSampler', 'steps', style.steps)
  set(graph, 'KSampler', 'cfg', style.cfg)
  set(graph, 'Latent', 'width', style.width)
  set(graph, 'Latent', 'height', style.height)
  set(graph, 'Save', 'filename_prefix', prefix)
  return graph
}

/** Ключ картинки: всё, от чего она зависит. Совпал с записанным и файл есть — второй раз карту не тратим. */
export function imageKey(style: ArtStyle, job: ImageJob): string {
  return createHash('sha256').update(JSON.stringify([style, job.prompt.trim(), job.seed])).digest('hex').slice(0, 16)
}

type Fetch = typeof fetch

/** Поставить граф, дождаться своей задачи, вернуть байты первой картинки ноды «Save». */
export async function runComfy(host: string, graph: Graph, options: { fetch?: Fetch; pollMs?: number; timeoutMs?: number } = {}): Promise<Uint8Array> {
  const f = options.fetch ?? fetch
  const pollMs = options.pollMs ?? 2000
  const timeoutMs = options.timeoutMs ?? 15 * 60_000
  const json = async (path: string, init?: RequestInit) => {
    const res = await f(host + path, init)
    if (!res.ok) throw new Error(`ComfyUI ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`)
    return res.json() as Promise<any>
  }
  const queued = await json('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: 'sepia-video-art' }),
  })
  const id: string = queued.prompt_id
  const save = Object.entries(graph).find(([, n]) => n._meta?.title === 'Save')![0]
  const started = Date.now()
  for (;;) {
    const history = (await json(`/history/${id}`))[id]
    if (history?.status?.status_str === 'error') throw new Error(`ComfyUI: задача ${id} упала — смотрите её историю в ComfyUI`)
    const image = history?.outputs?.[save]?.images?.[0]
    if (image) {
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'output' })
      const res = await f(`${host}/view?${query}`)
      if (!res.ok) throw new Error(`ComfyUI /view: HTTP ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    }
    if (Date.now() - started > timeoutMs) {
      // Снимаем только свою задачу; чужие в очереди не трогаем.
      await f(`${host}/api/jobs/${id}/cancel`, { method: 'POST' }).catch(() => undefined)
      throw new Error(`ComfyUI: задача ${id} не готова за ${Math.round(timeoutMs / 60_000)} мин — снята`)
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}
