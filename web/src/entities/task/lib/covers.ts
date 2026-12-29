import type { Pipeline, RunDetail, Step } from '@contract'
import { mediaParam } from '@/entities/pipeline/lib/media'

/** Обложка «до / после»: что было на входе и что вышло. `before` — null, если входа-файла у задачи нет. */
export interface Cover { before: string | null; after: string; kind: 'image' | 'video' }
export interface Covers { tasks: Record<string, Cover>; styles: Record<string, Cover> }

export const styleKey = (pipelineId: string, preset: string) => `${pipelineId}:${preset}`

/**
 * Обложки задач и стилей — из своих же прогонов: последний результат, а если есть отмеченный «лучшим» — он. Готовых
 * картинок-примеров в репозитории нет нарочно: пример, который модель не делала, обещал бы лишнее. Нет прогона — нет
 * обложки, экран покажет значок и фразу.
 */
export function coversOf(
  details: RunDetail[], pipelines: Pipeline[],
  urls: { original: (name: string, kind: 'image' | 'video') => string; result: (r: NonNullable<Step['result']>) => string },
): Covers {
  const tasks: Record<string, Cover & { starred: boolean }> = {}
  const styles: Record<string, Cover & { starred: boolean }> = {}
  // Первый найденный (он свежее) уступает место только отмеченному.
  const put = (box: Record<string, Cover & { starred: boolean }>, key: string, c: Cover & { starred: boolean }) => {
    if (!box[key] || (c.starred && !box[key]!.starred)) box[key] = c
  }
  for (const { run, steps } of details) {
    const p = pipelines.find((x) => x.id === run.pipelineId)
    if (!p) continue
    const media = mediaParam(p)
    for (const s of steps) {
      const r = s.result
      if (s.status !== 'succeeded' || !r || (r.kind !== 'image' && r.kind !== 'video')) continue
      const input = !media ? null : p.each?.param === media.name ? s.item : run.params[media.name]
      const c = { before: input != null ? urls.original(String(input), r.kind) : null, after: urls.result(r), kind: r.kind, starred: s.starred }
      put(tasks, p.task ?? 'other', c)
      const preset = run.vary?.param === 'preset' ? s.variant : run.params.preset
      if (preset != null) put(styles, styleKey(p.id, String(preset)), c)
    }
  }
  return { tasks, styles }
}
