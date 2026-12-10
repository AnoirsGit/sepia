// Журнал картинок урока — `art/manifest.json`: чем нарисована каждая картинка и как она подошла к сцене.
// Картинку генератора нельзя проверить кодом: буквы на стене, шесть пальцев, мысль не читается — это видно только
// глазами. Поэтому каждая картинка получает оценку соответствия тексту сцены 1–5 (так же, как в lantern).
// Ниже 4 — брак: запись уходит в историю, и следующий `npm run art` рисует эту картинку с другим seed.

/** Оценка, ниже которой картинка — брак. */
export const MIN_FIT = 4

export interface ArtRecord {
  scene: string
  key: string // ключ картинки (стиль, промпт, seed): совпал и файл есть — второй раз не рисуем
  seed: number
  prompt: string // промпт сцены как в раскадровке, без префикса стиля
  seconds: number // сколько считала карта
  fit?: number // оценка соответствия 1–5, ставит человек или агент глазами
  note?: string // почему такая оценка: «проступили буквы на стене»
  history?: { seed: number; key: string; fit: number; note?: string }[] // отбракованные попытки
}

export interface ArtManifest {
  version: 1
  images: Record<string, ArtRecord> // ключ — имя файла в art/
}

export const emptyManifest = (): ArtManifest => ({ version: 1, images: {} })

/**
 * Seed картинки: из раскадровки, а после каждого брака — следующий. Считается от числа отбракованных попыток, а не
 * хранится отдельно: повтор команды даёт тот же seed, а правка раскадровки (свой seed) начинает счёт заново.
 */
export function seedFor(manifest: ArtManifest, file: string, base: number): number {
  const rejected = manifest.images[file]?.history?.length ?? 0
  return base + rejected * 1000
}

/** Поставить оценку. Брак сразу уходит в историю: по ней следующий прогон возьмёт новый seed. */
export function rateImage(manifest: ArtManifest, file: string, fit: number, note: string): void {
  if (!Number.isInteger(fit) || fit < 1 || fit > 5) throw new Error(`оценка — от 1 до 5, а не ${fit}`)
  const record = manifest.images[file]
  if (record === undefined) throw new Error(`нет картинки ${file} в журнале: сначала нарисуйте её`)
  record.fit = fit
  if (note !== '') record.note = note
  else delete record.note
  if (fit < MIN_FIT) {
    record.history = [...(record.history ?? []), { seed: record.seed, key: record.key, fit, ...(note === '' ? {} : { note }) }]
  }
}

/** Что ещё не готово к ролику: картинки без оценки, брак, ещё не нарисованные. */
export function verdict(manifest: ArtManifest, files: string[]): { unrated: string[]; rejected: string[]; missing: string[] } {
  const result = { unrated: [] as string[], rejected: [] as string[], missing: [] as string[] }
  for (const file of files) {
    const record = manifest.images[file]
    if (record === undefined) result.missing.push(file)
    else if (record.fit === undefined) result.unrated.push(file)
    else if (record.fit < MIN_FIT) result.rejected.push(file)
  }
  return result
}

/** Карта глубины лежит рядом с картинкой: `kitchen.png` → `kitchen.depth.png`. */
export const depthFile = (file: string): string => file.replace(/\.[^./]+$/, '') + '.depth.png'
