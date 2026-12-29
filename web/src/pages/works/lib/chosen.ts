import type { Pipeline, Task } from '@contract'
import { offerFor } from '@/entities/task/lib/offer'
import { taskPath, type DiskFile } from '@/entities/task/lib/about'
import type { Work } from '@/entities/run/lib/works'

/** Сколько файлов за раз уносим в новую задачу: они едут в адресе, и дальше он становится слишком длинным. */
export const FILES_MAX = 50

type Visual = Work & { kind: 'image' | 'video' }
const visual = (w: Work): w is Visual => w.kind === 'image' || w.kind === 'video'

/** Что сделать с выбранным дальше: список задач — или, если нельзя, причина словами. */
export function nextOf(chosen: Work[], tasks: Task[], pipelines: Pipeline[]): Task[] | string {
  const kind = chosen[0]?.kind
  if (!chosen.every(visual)) return 'Дальше отправляются только картинки и видео: звук и текст можно скачать.'
  if (chosen.some((w) => w.kind !== kind)) return 'Дальше отправляются файлы одного вида: или картинки, или видео.'
  if (chosen.length > FILES_MAX) return `Дальше за раз отправляется не больше ${FILES_MAX} файлов.`
  const offer = offerFor(tasks, pipelines, kind as Visual['kind'], chosen.length)
  return offer.length ? offer : 'Для этих файлов подходящих задач нет.'
}

const fileOf = (w: Work): DiskFile => ({ root: w.root, path: w.path, kind: (w as Visual).kind })
export const nextPath = (task: Task, chosen: Work[]): string => taskPath(task.id, { files: chosen.map(fileOf) })

/**
 * Два выбранных — на страницу сравнения. Она собирается вокруг исходника, поэтому нужны два результата одного файла;
 * какие именно — `a` и `b` в адресе (`<прогон>:<шаг>`, те же ключи, что у вариантов на той странице).
 */
export function compareOf(two: Work[]): { to: string } | { why: string } {
  const [a, b] = two
  if (!a || !b || !visual(a) || a.kind !== b.kind || !a.item || a.item !== b.item) return { why: 'Сравнить можно два результата одного файла.' }
  return { to: `/compare/file/${encodeURIComponent(a.item)}?${new URLSearchParams({ a: a.id, b: b.id })}` }
}
