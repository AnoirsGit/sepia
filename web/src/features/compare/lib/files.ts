import type { Media, Pipeline, RunDetail, Step } from '@contract'

/** Одна сторона сравнения: оригинал или вариант результата. */
export interface Candidate {
  id: string // 'orig' или значение варианта
  label: string
  url: string
  kind: 'image' | 'video'
  media: Media | null
  gpuSeconds: number | null
  starrable: boolean
}

export interface CompareFile {
  name: string
  candidates: Candidate[] // первым — оригинал, дальше варианты по порядку шагов
}

export const ORIGINAL_ID = 'orig'

/** «4x-UltraSharp.pth» → «4x-UltraSharp»; число — «сид 42». Имя файла модели без расширения читается лучше. */
export function variantLabel(v: string | number | null): string {
  if (v === null) return 'результат'
  if (typeof v === 'number') return `сид ${v}`
  return v.replace(/\.(pth|pt|safetensors|ckpt|gguf)$/i, '')
}

/**
 * Прогон → список файлов для окна сравнения. Берём только готовые шаги с результатом;
 * файл без готовых вариантов в списке не нужен — сравнивать пока нечего.
 */
export function buildFiles(detail: RunDetail, pipeline: Pipeline | undefined, originalUrl: (name: string) => string): CompareFile[] {
  const eachParam = pipeline?.each ? pipeline.params.find((p) => p.name === pipeline.each!.param) : undefined
  if (eachParam && eachParam.type !== 'image' && eachParam.type !== 'video') return []
  const byItem = new Map<string, Step[]>()
  for (const s of detail.steps) {
    if (s.status !== 'succeeded' || !s.result || s.item == null) continue
    const k = String(s.item)
    byItem.set(k, [...(byItem.get(k) ?? []), s])
  }
  return [...byItem.entries()].map(([name, steps]) => {
    const kind = steps[0]!.result!.kind
    return {
      name,
      candidates: [
        { id: ORIGINAL_ID, label: 'Оригинал', url: originalUrl(name), kind, media: null, gpuSeconds: null, starrable: false },
        ...steps.map((s): Candidate => ({
          id: String(s.variant ?? 'result'), label: variantLabel(s.variant), url: s.result!.url, kind: s.result!.kind,
          media: s.result!, gpuSeconds: s.result!.gpuSeconds, starrable: true,
        })),
      ],
    }
  })
}

/** Какие стороны выбраны по умолчанию: А — оригинал, Б — первый готовый вариант. */
export function defaultSides(file: CompareFile): { a: string; b: string } {
  return { a: ORIGINAL_ID, b: file.candidates[1]?.id ?? ORIGINAL_ID }
}

export const findCandidate = (file: CompareFile, id: string): Candidate => file.candidates.find((c) => c.id === id) ?? file.candidates[0]!

/** Только варианты, без оригинала: по ним идут цифры 1–9. */
export const variantsOf = (file: CompareFile) => file.candidates.filter((c) => c.starrable)
