import type { Pipeline, Task, TaskId } from '@contract'

/**
 * Задача словами человека: глагол для кнопки запуска («Увеличить · ~36 с») и фраза «что получится» для меню и списка.
 * Имена моделей и пайплайнов сюда не попадают: человек выбирает дело, а не программу.
 */
export interface TaskAbout { verb: string; phrase: string }

export const ABOUT: Record<TaskId, TaskAbout> = {
  upscale: { verb: 'Увеличить', phrase: 'Сделать картинку больше и чётче' },
  'upscale-video': { verb: 'Увеличить', phrase: 'Каждый кадр крупнее, звук тот же' },
  restyle: { verb: 'Перерисовать', phrase: 'Акварель, аниме, масло и другие' },
  faces: { verb: 'Довести лица', phrase: 'Поправить лица, фон не трогать' },
  'product-scene': { verb: 'Поставить в сцену', phrase: 'Товар с фото — сразу в интерьере' },
  banner: { verb: 'Собрать баннер', phrase: 'До трёх товаров, место под текст' },
  film: { verb: 'Собрать ролик', phrase: 'Из сцен и слов диктора — mp4' },
  other: { verb: 'Запустить', phrase: 'Свои графы и программы' },
}

/** Раздел верхнего меню. Решает, что на входе, а если файлов нет — что на выходе: ролик из текста живёт в «Видео». */
export type SectionId = 'image' | 'video' | 'other'
export const SECTION_LABEL: Record<SectionId, string> = { image: 'Фото', video: 'Видео', other: 'Другое' }

export function sectionOf(task: Task, pipelines: Pipeline[]): SectionId {
  if (task.id === 'other') return 'other'
  const m = task.models[0]
  if (!m) return 'other'
  if (m.media) return m.media
  const kind = pipelines.find((p) => p.id === m.target.pipelineId)?.kind
  return kind === 'image' || kind === 'video' ? kind : 'other'
}

/** Задачи по разделам, порядок задач — как в каталоге. Пустых разделов нет. */
export function sectionsOf(tasks: Task[], pipelines: Pipeline[]): Array<{ id: SectionId; label: string; tasks: Task[] }> {
  return (['image', 'video', 'other'] as const)
    .map((id) => ({ id, label: SECTION_LABEL[id], tasks: tasks.filter((t) => sectionOf(t, pipelines) === id) }))
    .filter((s) => s.tasks.length > 0)
}

export interface DiskFile { root: string; path: string; kind: 'image' | 'video' }

/**
 * Главный экран с выбранной задачей (и моделью): сюда ведут меню, поиск, плитки и «дальше» из просмотра. Файлы — те,
 * что уже лежат на диске: в адресе их корень и путь, сами они никуда не копируются. Вид у всех один.
 */
export function taskPath(task: string, opts: { model?: string; file?: DiskFile; files?: DiskFile[] } = {}): string {
  const q = new URLSearchParams({ task, ...(opts.model ? { model: opts.model } : {}) })
  const files = opts.files ?? (opts.file ? [opts.file] : [])
  for (const f of files) q.append('pc', `${f.root}/${f.path}`)
  if (files[0]) q.set('kind', files[0].kind)
  return `/?${q}`
}
