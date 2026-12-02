import type { Preset } from '@contract'

/** «4x-UltraSharp.pth» → «4x-UltraSharp»; число — «сид 42»; стиль — подпись набора («Акварель»), а не ключ. */
export function variantLabel(v: string | number | null, presets?: Preset[]): string {
  if (v === null) return 'результат'
  const preset = presets?.find((x) => x.id === String(v))
  if (preset) return preset.label
  if (typeof v === 'number') return `сид ${v}`
  return v.replace(/\.(pth|pt|safetensors|ckpt|gguf)$/i, '')
}

/** Как файл назывался у человека: `Run.itemNames` (старый сервер его не отдаёт — тогда имя на диске как есть). */
export function itemLabel(names: Record<string, string> | undefined, item: string | number | null): string {
  if (item === null) return ''
  return names?.[String(item)] ?? String(item)
}
