import type { Pipeline, PipelineParam } from '@contract'

/** Параметр, в который кладутся файлы: первый с типом image/video. */
export const mediaParam = (p: Pipeline): PipelineParam | undefined => p.params.find((x) => x.type === 'image' || x.type === 'video')

/**
 * Куда ведёт «Повторить с другими настройками»: в полосу на главной — она начинается с файлов, — а у пайплайна без
 * файлов на входе (ролик из описания, шаг 10) — в подробную форму: полоса без файла его поля не покажет.
 */
export const repeatPath = (p: Pipeline | undefined, runId: string): string => `${p && !mediaParam(p) ? '/new' : '/'}?repeat=${runId}`

/** Подходит ли пайплайн к загруженным файлам: вид совпал, а если файл один-единственный параметр (не «каждый файл — шаг») — файл должен быть один. */
export function accepts(p: Pipeline, kind: 'image' | 'video', count: number): boolean {
  const m = mediaParam(p)
  if (!m || m.type !== kind) return false
  return p.each?.param === m.name || count === 1
}
