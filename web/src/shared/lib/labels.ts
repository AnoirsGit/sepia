import type { Pipeline, Preset, Run, Step } from '@contract'

/** Человеческие названия моделей апскейла: по ним варианты узнают в подписях, а не по именам файлов. */
const MODEL_NAMES: Record<string, string> = {
  RealESRGAN_x2plus: '×2, быстрый',
  RealESRGAN_x4plus: '×4',
  '4x-UltraSharp': '×4, резкий',
  '4x_NMKD-Siax_200k': '×4, мягкий',
  '4xLSDIR': '×4, фото',
  'realesr-animevideov3': 'аниме ×4',
  'realesr-general-x4v3': '×4, универсальный',
  seedvr2_ema_3b_fp8_e4m3fn: 'SeedVR2 3B',
}

/** Файл модели → название. Неизвестная — имя файла без расширения. */
export function modelName(file: string): string {
  const base = file.replace(/\.(pth|pt|safetensors|ckpt|gguf)$/i, '')
  return MODEL_NAMES[base] ?? base
}

/** «0.8» → «0,8»: числа в подписях пишем по-русски. */
export const ruNumber = (v: string | number): string => String(v).replace(/^(-?\d+)\.(\d+)$/, '$1,$2')

/** «4x-UltraSharp.pth» → «×4, резкий»; число — «сид 42»; стиль — подпись набора («Акварель»), а не ключ. */
export function variantLabel(v: string | number | null, presets?: Preset[]): string {
  if (v === null) return 'результат'
  const preset = presets?.find((x) => x.id === String(v))
  if (preset) return preset.label
  if (typeof v === 'number') return `сид ${v}`
  return /\.(pth|pt|safetensors|ckpt|gguf)$/i.test(v) || MODEL_NAMES[v] ? modelName(v) : v
}

/** Как файл назывался у человека: `Run.itemNames` (старый сервер его не отдаёт — тогда имя на диске как есть). */
export function itemLabel(names: Record<string, string> | undefined, item: string | number | null): string {
  if (item === null) return ''
  return names?.[String(item)] ?? String(item)
}

const clip = (s: string, n = 30) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s)

/** «своя подсказка: “Make it blue…”» — первые ~30 знаков своего текста. */
export const promptLabel = (prompt: string) => `своя подсказка: “${clip(prompt.replace(/\s+/g, ' ').trim())}”`

/**
 * Что именно сделано в этом шаге — для подписи под картинкой:
 * стиль → его название; сравниваемый параметр → «Сила стилевой LoRA 0,8»; модель → человеческое имя;
 * иначе, если текст подсказки свой (не по умолчанию), — «своя подсказка: “…”».
 */
export function stepCaption(step: Step, run: Pick<Run, 'params' | 'vary'>, pipeline: Pipeline | undefined): string {
  const presets = pipeline?.presets
  const v = step.variant
  if (v !== null && v !== undefined) {
    const param = run.vary?.param
    if (param && param !== 'preset' && param !== 'model') {
      const label = pipeline?.params.find((p) => p.name === param)?.label ?? param
      return `${label} ${ruNumber(v)}`
    }
    return variantLabel(v, presets)
  }
  if (typeof run.params.preset === 'string') return variantLabel(run.params.preset, presets)
  if (typeof run.params.model === 'string') return modelName(run.params.model)
  const prompt = run.params.prompt
  const def = pipeline?.params.find((p) => p.name === 'prompt')?.default
  if (typeof prompt === 'string' && prompt.trim() && prompt !== def) return promptLabel(prompt)
  return 'результат'
}
