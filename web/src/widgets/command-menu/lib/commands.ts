import type { Pipeline, Run, Task } from '@contract'
import { pipelineById } from '@/entities/pipeline/model/store'
import { RUN_LABEL } from '@/entities/run/lib/status'
import { runTitle } from '@/entities/run/lib/summary'
import { ABOUT, SECTION_LABEL, sectionOf, taskPath } from '@/entities/task/lib/about'
import { modelTitle } from '@/entities/task/lib/models'
import { formatShortDate } from '@/shared/lib/format'
import type { Command } from './search'

/** Сколько работ показывать, пока ничего не набрали. */
export const RECENT = 5

// Как ещё называют страницу: по этим словам её ищут, а на экране их нет.
const ALSO: Record<string, string> = {
  '/': 'новое задание запустить главная',
  '/works': 'лента история результаты прогоны готовое',
  '/map': 'карта очередь память пауза comfyui играю',
  '/compare': 'сравнение до после',
  '/journal': 'статистика сбои ошибки время',
  '/pipelines': 'каталог рецепты модели',
  '/new': 'новый прогон все поля',
}

/** Всё, что можно найти. Ничего не запускает — только ведёт на нужный экран, поэтому промах ничего не стоит. */
export function buildCommands({ tasks, pipelines, runs, pages }: { tasks: Task[]; pipelines: Pipeline[]; runs: Run[]; pages: Array<{ to: string; label: string }> }): Command[] {
  return [
    ...tasks.map((t): Command => ({
      id: `t:${t.id}`, group: 'Что сделать', label: t.label, hint: ABOUT[t.id].phrase, icon: t.id, to: taskPath(t.id),
      words: `${ABOUT[t.id].verb} ${SECTION_LABEL[sectionOf(t, pipelines)]}`,
    })),
    ...tasks.flatMap((t) => t.models.map((m): Command => ({
      id: `m:${t.id}:${m.id}`, group: 'Модели', label: modelTitle(m), hint: m.hint, note: t.label, icon: t.id, onQuery: true, to: taskPath(t.id, { model: m.id }),
      words: [m.label, m.id, pipelineById(pipelines, m.target.pipelineId)?.title, ...m.toggles.map((g) => g.label)].filter(Boolean).join(' '),
    }))),
    ...runs.map((r, i): Command => ({
      id: `r:${r.id}`, group: 'Последние работы', label: runTitle(r, pipelineById(pipelines, r.pipelineId)), note: `${RUN_LABEL[r.status]}, ${formatShortDate(r.createdAt)}`, onQuery: i >= RECENT, to: `/runs/${r.id}`,
    })),
    ...pages.map((p): Command => ({ id: `p:${p.to}`, group: 'Страницы', label: p.label, words: ALSO[p.to], to: p.to })),
  ]
}
