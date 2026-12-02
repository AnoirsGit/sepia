// Номер задачи ComfyUI (prompt_id) из ключа шага — один и тот же при любом повторе (шаг 2, «Дубля не будет»).
//
// UUID версии 5 — это хэш SHA-1 от «пространства имён» и имени, в котором часть битов заменена на метку версии.
// Один и тот же ключ даёт один и тот же номер на любой машине и в любой момент: воркер, который взял прогон
// после мёртвого, посчитает тот же номер и спросит ComfyUI именно про него. Случайный UUID так не умеет.
import { createHash } from 'node:crypto'

// Своё пространство имён sepia: случайно выбранный, но навсегда зафиксированный UUID. Менять нельзя —
// номера уже отправленных задач перестали бы совпадать с теми, что считаются сейчас.
const NAMESPACE = 'b6f0a9d2-3c1e-4e57-9a48-7d52c0e1f3a6'

export function uuidV5(name: string, namespace: string = NAMESPACE): string {
  const ns = Buffer.from(namespace.replaceAll('-', ''), 'hex')
  const h = createHash('sha1').update(ns).update(name, 'utf8').digest().subarray(0, 16)
  h[6] = (h[6]! & 0x0f) | 0x50 // версия 5
  h[8] = (h[8]! & 0x3f) | 0x80 // вариант RFC 4122
  const x = h.toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

/**
 * Номер задачи для n-й отправки шага. Ключ шага — `<run_id>:<seq>` (колонка `idempotency_key`); n растёт, только
 * когда доказано, что прошлая отправка не оставила и не оставит результата, — тогда это новая задача, а не повтор.
 */
export function stepPromptId(idempotencyKey: string, submission: number): string {
  return uuidV5(`${idempotencyKey}#${submission}`)
}
