import { useEffect, useState } from 'react'
import { api, originalUrl } from '@/shared/api'
import { itemLabel } from '@/shared/lib/labels'

export interface Source { name: string; title: string; kind: 'image' | 'video'; url: string; results: number; runs: number }

/**
 * Исходники, у которых уже есть результаты: собираем из списка прогонов (отдельного списка в API нет).
 * Берём только прогоны по файлам, где параметр деления — картинка или видео.
 */
export function useSources(enabled: boolean) {
  const [sources, setSources] = useState<Source[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled || sources) return
    let dead = false
    ;(async () => {
      const [runs, pipelines] = await Promise.all([api.listRuns(), api.listPipelines()])
      const byName = new Map<string, Source & { runIds: Set<string> }>()
      for (const run of runs.filter((r) => r.doneSteps > 0)) {
        const p = pipelines.find((x) => x.id === run.pipelineId)
        const each = p?.each ? p.params.find((x) => x.name === p.each!.param) : undefined
        if (each?.type !== 'image' && each?.type !== 'video') continue
        const d = await api.getRun(run.id)
        for (const s of d.steps) {
          // Звук и текст (шаг 9б) окну сравнения не по силам: сравниваются картинки и ролики.
          if (!s.result || s.item == null || (s.result.kind !== 'image' && s.result.kind !== 'video')) continue
          const name = String(s.item)
          const cur = byName.get(name) ?? { name, title: itemLabel(run.itemNames, name), kind: s.result.kind, url: originalUrl(name), results: 0, runs: 0, runIds: new Set<string>() }
          cur.results += 1
          if (!cur.runIds.has(run.id)) { cur.runIds.add(run.id); cur.runs += 1 }
          byName.set(name, cur)
        }
      }
      if (!dead) setSources([...byName.values()].map(({ runIds: _r, ...s }) => s))
    })().catch((e) => { if (!dead) setError(e instanceof Error ? e.message : 'Не удалось получить список') })
    return () => { dead = true }
  }, [enabled, sources])
  return { sources, error }
}
