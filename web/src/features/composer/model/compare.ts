import type { NewRun, Pipeline, Upload } from '@contract'
import { variantsOf } from '@/entities/pipeline/lib/groups'
import { carryVariant } from '@/features/new-run/model/variants'
import { missingFields, type Draft } from '@/features/new-run/model/request'
import { accepts, needsStyle, requestOf, withUploads } from './composer'

export interface VariantRun { pipeline: Pipeline; req: NewRun }

/**
 * «Сравнить варианты»: те же файлы и общие настройки через каждый вариант группы — по запросу на вариант, в порядке
 * группы. Вариант, который файлам не подходит или которому чего-то не хватает, пропускается и попадает в `skipped`.
 * Отдельной сущности «пачка» нет: это просто N обычных прогонов, один за другим.
 */
export function compareRequests(
  all: Pipeline[], current: Pipeline, draft: Draft, uploads: Upload[], familyOf: (name: string) => string | undefined,
): { runs: VariantRun[]; skipped: Pipeline[] } {
  const runs: VariantRun[] = []
  const skipped: Pipeline[] = []
  const kind = uploads[0]?.kind
  for (const v of variantsOf(all, current)) {
    if (!kind || !accepts(v, kind, uploads.length)) { skipped.push(v); continue }
    const d = withUploads(v, v.id === current.id ? draft : carryVariant(current, v, draft, familyOf), uploads)
    if (missingFields(v, d).length || needsStyle(v, d)) { skipped.push(v); continue }
    runs.push({ pipeline: v, req: requestOf(v, d) })
  }
  return { runs, skipped }
}
