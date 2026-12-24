// Шаг 9-0: ключ против повторной постановки — разбор заголовка и отпечаток тела. Чистые функции, без базы:
// что делать с найденным прогоном, решает app.ts, а где он лежит — runs.ts (`findByKey`).
import { createHash } from 'node:crypto'

/** Заголовок, в котором клиент присылает ключ. Имя — из черновика IETF `Idempotency-Key` и как у Stripe. */
export const IDEMPOTENCY_HEADER = 'idempotency-key'

/**
 * Ключ из заголовка. Нет заголовка — `null`: постановка как раньше, каждый запрос — новый прогон.
 * Ключ придумывает клиент (случайный UUID или номер своей задачи), сервер его не толкует, только сверяет.
 * Ограничения — чтобы ключ был строкой, которую можно показать и найти: 1–255 видимых знаков ASCII (Stripe —
 * «до 255 символов»). Кавычки по краям снимаются: черновик IETF пишет ключ строкой структурированного поля
 * (`Idempotency-Key: "8e03…"`), Stripe — без кавычек; принимаем оба вида как один и тот же ключ.
 */
export function parseKey(raw: string | string[] | undefined): { key: string | null } | { error: string } {
  if (raw === undefined) return { key: null }
  if (Array.isArray(raw)) return { error: 'Заголовок Idempotency-Key пришёл дважды — нужен один ключ.' }
  const key = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw
  if (!/^[\x21\x23-\x7e]{1,255}$/.test(key)) {
    return { error: 'Idempotency-Key — от 1 до 255 видимых знаков ASCII без пробелов и кавычек внутри, например UUID.' }
  }
  return { key }
}

/** JSON с ключами объектов по алфавиту: `{a,b}` и `{b,a}` — одно и то же тело. Порядок массивов значим. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/**
 * Отпечаток тела запроса: им повтор отличают от ошибки клиента. Тот же ключ и тот же отпечаток — повтор,
 * отвечаем найденным прогоном; тот же ключ и другой отпечаток — клиент взял старый ключ для новой просьбы, 422.
 * Считается по телу как пришло, а не по нормализованному `RunInput`: сверяем «то же ли прислали», а не «тот же ли
 * получится прогон» — второе зависит от каталога и файлов на диске, которые между попытками могли измениться.
 */
export function requestHash(body: unknown): string {
  return createHash('sha256').update(canonical(body)).digest('hex')
}
