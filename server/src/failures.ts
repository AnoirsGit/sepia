// Шаг 6: вид сбоя шага из закрытого списка (FAILURES в shared/types.ts, ограничение в базе — миграция 006).
//
// Вид решается там, где ошибка понятна: клиент ComfyUI знает, что 413 — «файл велик», а `OutOfMemoryError` — «нет памяти
// карты»; исполнитель знает, что вышел срок шага. Здесь — только чтение того, что они сказали. Всё, что никто не
// пометил, — `internal`: не «прочее», а сигнал «этот сбой не предусмотрен — прочитай его и добавь вид».
import type { Failure } from '../../shared/types.ts'
import { ComfyError } from './providers/comfy.ts'

/**
 * Сбой шага, вид которого знает исполнитель: срок вышел, входной файл пропал, результата нет. `tries` — шаг пробовали
 * не один раз (шаг 13з): сколько попыток было до этого итога, в событие `step.failed`.
 */
export class StepFailure extends Error {
  readonly failure: Failure
  readonly gpuSeconds: number
  readonly tries: number
  constructor(failure: Failure, message: string, gpuSeconds = 0, tries = 1) { super(message); this.failure = failure; this.gpuSeconds = gpuSeconds; this.tries = tries }
}

/** Вид сбоя, текст для человека и сколько секунд карта отработала до сбоя (их списывают: карта работала). */
export function failureOf(e: unknown): { failure: Failure; message: string; gpuSeconds: number } {
  if (e instanceof ComfyError || e instanceof StepFailure) return { failure: e.failure, message: e.message, gpuSeconds: e.gpuSeconds }
  return { failure: 'internal', message: e instanceof Error ? e.message : String(e), gpuSeconds: 0 }
}
