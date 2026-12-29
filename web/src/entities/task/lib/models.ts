import type { TaskModel } from '@contract'
import { modelName } from '@/shared/lib/labels'

/**
 * Имя модели для человека. У файла с диска подпись — имя файла, а под картинками та же модель подписана «×4, резкий»;
 * два имени у одной вещи и путали. Здесь — то же имя, что под картинками; незнакомый файл остаётся именем файла.
 */
export function modelTitle(m: Pick<TaskModel, 'id' | 'label' | 'source'>): string {
  if (m.source !== 'disk') return m.label
  const known = modelName(m.id)
  return known === m.id.replace(/\.(pth|pt|safetensors|ckpt|gguf)$/i, '') ? m.label : known
}

/** Имя файла под человеческим именем — чтобы узнать модель на диске. null — показывать нечего: имя и есть файл. */
export const modelFile = (m: Pick<TaskModel, 'id' | 'label' | 'source'>): string | null => (m.source === 'disk' && modelTitle(m) !== m.label ? m.label : null)
