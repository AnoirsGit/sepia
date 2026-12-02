// Заголовок файла .safetensors: первые 8 байт — длина заголовка (little-endian), дальше JSON с описанием тензоров
// и необязательным блоком `__metadata__`. Читаем только заголовок, сам файл (гигабайты) не трогаем.
import { open, stat } from 'node:fs/promises'

export const MAX_HEADER = 100 * 1024 * 1024 // заголовок больше 100 МБ — не LoRA, а мусор или ловушка

export class BadSafetensors extends Error {}

export interface LoraMeta {
  triggers: string[]
  title: string | null
  /** Под какую модель обучена — по записи в самом файле; null — не сказано или модель нам неизвестна. */
  base: string | null
}

/**
 * Семейство по метаданным обучения. Папка — догадка человека, запись тренера — факт: LoRA Krea 2, положенная
 * в `loras/krea`, всё равно Krea 2 (02.12: владелец положил так, и sepia её не видела).
 * Знаем только семейства наших пайплайнов; остальное — null, тогда решает папка.
 */
export function baseFamily(m: Record<string, unknown>): string | null {
  const raw = [m.ss_base_model_version, m['modelspec.architecture']].find((x) => typeof x === 'string' && x.trim() !== '') as string | undefined
  if (!raw) return null
  const s = raw.toLowerCase().split('/')[0]!.replace(/[^a-z0-9]/g, '')
  if (s.startsWith('krea2')) return 'krea2'
  if (s.startsWith('qwen')) return 'qwen'
  return null
}

/** Читает и проверяет заголовок; возвращает JSON-объект. Бросает BadSafetensors с русским объяснением. */
export async function readHeader(path: string): Promise<Record<string, any>> {
  const { size } = await stat(path)
  if (size < 10) throw new BadSafetensors('Файл слишком короткий для .safetensors.')
  const fh = await open(path, 'r')
  try {
    const lenBuf = Buffer.alloc(8)
    await fh.read(lenBuf, 0, 8, 0)
    const len = lenBuf.readBigUInt64LE()
    if (len < 2n || len > BigInt(MAX_HEADER) || len > BigInt(size - 8)) throw new BadSafetensors('Заголовок .safetensors повреждён: длина не сходится с размером файла.')
    const buf = Buffer.alloc(Number(len))
    await fh.read(buf, 0, Number(len), 8)
    let header: unknown
    try {
      header = JSON.parse(buf.toString('utf8'))
    } catch {
      throw new BadSafetensors('Заголовок .safetensors — не JSON.')
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) throw new BadSafetensors('Заголовок .safetensors должен быть объектом.')
    const dataSize = size - 8 - Number(len)
    for (const [key, t] of Object.entries(header as Record<string, any>)) {
      if (key === '__metadata__') continue
      const ok = t && typeof t.dtype === 'string' && Array.isArray(t.shape) && t.shape.every(Number.isInteger) &&
        Array.isArray(t.data_offsets) && t.data_offsets.length === 2 && t.data_offsets.every(Number.isInteger) && t.data_offsets[0] <= t.data_offsets[1]
      if (!ok) throw new BadSafetensors(`Тензор «${key}» описан неверно: нужны dtype, shape и data_offsets.`)
      if (t.data_offsets[1] > dataSize) throw new BadSafetensors('Файл обрезан: данные короче, чем сказано в заголовке.')
    }
    return header as Record<string, any>
  } finally {
    await fh.close()
  }
}

/** Пять самых частых тегов из `ss_tag_frequency` (строка JSON: {набор: {тег: сколько раз}}). */
export function topTags(raw: unknown, n = 5): string[] {
  try {
    const sets = JSON.parse(String(raw)) as Record<string, Record<string, number>>
    const sum = new Map<string, number>()
    for (const tags of Object.values(sets)) for (const [t, c] of Object.entries(tags)) sum.set(t.trim(), (sum.get(t.trim()) ?? 0) + Number(c))
    return [...sum].filter(([t]) => t).sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t)
  } catch {
    return []
  }
}

/** Название и триггеры из `__metadata__` заголовка. */
export function metaFromHeader(header: Record<string, any>): LoraMeta {
  const m = (header.__metadata__ ?? {}) as Record<string, unknown>
  // Сервисы обучения пишут в название номер задания («dacdp9te878c73ae3340»): человеку он ничего не говорит,
  // и LoRA в списке не узнать (02.12). Такое название пропускаем — тогда подписью будет имя файла.
  const machineId = (s: string) => /^[a-z0-9]{16,}$/i.test(s) && /\d/.test(s) && /[a-z]/i.test(s)
  const title = [m['modelspec.title'], m.ss_output_name].find((x) => typeof x === 'string' && x.trim() !== '' && !machineId(x.trim()))
  return { triggers: m.ss_tag_frequency ? topTags(m.ss_tag_frequency) : [], title: (title as string | undefined) ?? null, base: baseFamily(m) }
}

/** Файл `<имя>.metadata.json` рядом (формат LoRA Manager): `model_name`, `trainedWords` — сверху или в `civitai`. */
export function metaFromSidecar(json: any): Partial<LoraMeta> {
  const words = json?.trainedWords ?? json?.civitai?.trainedWords
  return {
    triggers: Array.isArray(words) ? words.filter((w: unknown) => typeof w === 'string' && w.trim()).map((w: string) => w.trim()) : undefined,
    title: typeof json?.model_name === 'string' && json.model_name.trim() ? json.model_name.trim() : undefined,
  }
}
