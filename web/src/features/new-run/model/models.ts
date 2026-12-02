import type { ModelFile, PipelineParam } from '@contract'
import { sizeText } from './loras'

/** Подходит ли файл параметру по семейству: у параметра семьи нет, у файла она неизвестна или совпала. */
export const modelFits = (param: Pick<PipelineParam, 'family'>, f: Pick<ModelFile, 'family'>): boolean => !param.family || !f.family || f.family === param.family

/** Строка в списке: файл, размер, семейство («семейство не указано» — когда неизвестно). */
export function modelLabel(f: ModelFile, familyLabel: (id: string) => string): string {
  return `${f.name} · ${sizeText(f.bytes)} · ${f.family ? familyLabel(f.family) : 'семейство не указано'}`
}

/**
 * Что можно выбрать: файлы подходящего семейства (и без семейства); выбранное значение остаётся в списке всегда,
 * даже если файла уже нет на диске, — иначе список «съел» бы значение по умолчанию молча.
 */
export function modelOptions(param: PipelineParam, files: ModelFile[], current: string): string[] {
  const names = files.filter((f) => modelFits(param, f)).map((f) => f.name)
  return names.includes(current) || !current ? names : [current, ...names]
}
