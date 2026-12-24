// Список разрешённых Host: защита от DNS rebinding. Чужая страница может заставить браузер владельца
// слать запросы на 127.0.0.1 под своим именем; по Host мы такие запросы отличаем и отклоняем.
import { hostname } from 'node:os'

/** Разобрать заголовок Host на имя (нижний регистр, без скобок у IPv6) и порт ('' — не указан). */
export function splitHost(h: string): { name: string; port: string } {
  const m = /^(\[[^\]]+\]|[^:]*)(?::(\d*))?$/.exec(h.trim().toLowerCase())
  if (!m) return { name: h.toLowerCase(), port: '' }
  return { name: m[1]!.replace(/^\[|\]$/g, ''), port: m[2] ?? '' }
}

/**
 * Запрос — с этого же ПК и не через прокси (шаг 9д): команды и их вывод наружу не отдаём, даже в тейлнет. Адрес соединения
 * один прокси не отличает (`tailscale serve` приходит с 127.0.0.1), поэтому смотрим и на его заголовки.
 */
export function fromThisPc(ip: string | undefined, headers: Record<string, unknown>): boolean {
  const addr = (ip ?? '').replace(/^::ffff:/, '')
  if (!(addr === '::1' || /^127\./.test(addr))) return false
  return !Object.keys(headers).some((h) => h === 'forwarded' || h === 'via' || h === 'x-real-ip' || h.startsWith('x-forwarded-') || h.startsWith('tailscale-'))
}
/** Запрос прислала страница в браузере: `Origin` и `Sec-Fetch-*` ставит он сам, скрипту страницы их не убрать. */
export const fromBrowser = (headers: Record<string, unknown>): boolean => headers.origin !== undefined || headers['sec-fetch-site'] !== undefined

/** Пускать ли запрос с таким Host. `extra` — SEPIA_ALLOWED_HOSTS: имена, с портом или без. */
export function hostAllowed(header: string | undefined, o: { port: number; hosts: string[]; extra?: string[]; hostname?: string }): boolean {
  if (!header) return false
  const { name, port } = splitHost(header)
  const ownPort = String(o.port)
  const withPort = (names: string[]) => names.some((n) => n.toLowerCase() === name) && port === ownPort
  if (withPort(['127.0.0.1', 'localhost', '::1', ...o.hosts])) return true
  const short = (o.hostname ?? hostname()).toLowerCase().split('.')[0]!
  if ((name === short || name.endsWith('.ts.net')) && (port === '' || port === ownPort)) return true
  return (o.extra ?? []).some((x) => {
    const e = splitHost(x)
    return e.name === name && (e.port === '' || e.port === port)
  })
}
