import type { Pipeline, PipelineParam } from '@contract'

const isMedia = (x: PipelineParam) => x.type === 'image' || x.type === 'video'

/** Параметр, в который кладутся файлы: первый с типом image/video. */
export const mediaParam = (p: Pipeline): PipelineParam | undefined => p.params.find(isMedia)

/**
 * Сколько файлов пайплайн берёт за один запуск. «Каждый файл — шаг» — сколько разрешает описание; иначе у каждого
 * файла своё поле (три товара баннера). 0 — файлы ему не нужны: ролик из описания, картинка по тексту.
 */
export function capacity(p: Pipeline): number {
  const m = mediaParam(p)
  if (!m) return 0
  return p.each?.param === m.name ? p.each.max : p.params.filter((x) => x.type === m.type).length
}

/**
 * Куда ведёт «Повторить с другими настройками»: в панель задания на главной. Она знает и задачи без файла, поэтому
 * адрес один на все пайплайны. `part` — не весь прогон: одна картинка (номер шага) или только то, что не вышло.
 */
export const repeatPath = (runId: string, part?: number | 'failed'): string => `/?repeat=${runId}${part === undefined ? '' : `&part=${part}`}`

/** Подходит ли пайплайн к загруженным файлам: вид совпал и столько он за раз возьмёт. */
export function accepts(p: Pipeline, kind: 'image' | 'video', count: number): boolean {
  return mediaParam(p)?.type === kind && count <= capacity(p)
}
