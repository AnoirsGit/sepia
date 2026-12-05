import type { Pipeline, Task } from '@contract'
import { accepts } from '@/entities/pipeline/lib/media'

/**
 * Что можно сделать с этими файлами: у задачи остаются модели, чей пайплайн их принимает (вид и сколько), у модели —
 * галочки, чей пайплайн тоже принимает. Задача без моделей пропадает: видео — видеозадачи, картинки — остальные.
 */
export function offerFor(tasks: Task[], pipelines: Pipeline[], kind: 'image' | 'video', count: number): Task[] {
  const ok = (id: string) => { const p = pipelines.find((x) => x.id === id); return !!p && accepts(p, kind, count) }
  return tasks
    .map((t) => ({ ...t, models: t.models.filter((m) => ok(m.target.pipelineId)).map((m) => ({ ...m, toggles: m.toggles.filter((g) => ok(g.target.pipelineId)) })) }))
    .filter((t) => t.models.length > 0)
}
