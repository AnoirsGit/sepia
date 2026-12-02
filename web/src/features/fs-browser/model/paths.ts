// Чистая логика проводника: пути, хлебные крошки, подписи. Без React и без запросов — всё проверяется тестами.
import type { FsRoot, Upload } from '@contract'

/** Вход с этого ПК, как его ждёт сервер: `fs:<корень>/<путь>` (docs/contract.md, «Папки и файлы»). */
export const fsItemName = (root: string, path: string) => `fs:${root}/${path}`

export function parseFsItem(item: string): { root: string; path: string } | null {
  if (!item.startsWith('fs:')) return null
  const body = item.slice(3)
  const i = body.indexOf('/')
  return i <= 0 ? null : { root: body.slice(0, i), path: body.slice(i + 1) }
}

export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)

export function parentPath(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

/** Хлебные крошки без корня: `a/b/c` → [{a, a}, {b, a/b}, {c, a/b/c}]. Корень рисует вызывающий. */
export function crumbs(path: string): Array<{ name: string; path: string }> {
  if (!path) return []
  const parts = path.split('/')
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))
}

/** «свободно 173 ГБ» — десятичные, как у диска в системе; не узнали — пусто. */
export function formatFree(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return ''
  if (bytes >= 1e12) return `свободно ${(bytes / 1e12).toFixed(1).replace('.', ',')} ТБ`
  if (bytes >= 1e9) return `свободно ${Math.round(bytes / 1e9)} ГБ`
  return `свободно ${Math.max(1, Math.round(bytes / 1e6))} МБ`
}

/** Короткая подпись места: «Работа / Заказчик А». Корень, которого уже нет в списке, показываем по id. */
export function placeText(roots: FsRoot[], root: string, path: string): string {
  const label = roots.find((r) => r.id === root)?.label ?? root
  return path ? `${label} / ${path.replace(/\//g, ' / ')}` : label
}

/** Что показать в блоке «Куда сохранить», когда корень не стандартный. */
export function saveWhere(roots: FsRoot[], save: { root?: string; dir: string }): string {
  return placeText(roots, save.root || 'outputs', save.dir.trim())
}

/** Файл из проводника → то, что composer держит как загруженное (ключ `name` — вход `fs:`). Превью — кадр с сервера. */
export function uploadOfFile(root: string, dir: string, e: { name: string; kind: 'image' | 'video'; size: number }, thumbOf: (root: string, path: string) => string): Upload {
  const path = joinPath(dir, e.name)
  const thumb = thumbOf(root, path)
  return { name: fsItemName(root, path), original: e.name, bytes: e.size, url: thumb, thumb, kind: e.kind, width: null, height: null, seconds: null }
}

/** Добавить выбранное к уже лежащему: повтор по имени не плодится, порядок прежний, лишнее сверх лимита — отказ. */
export function mergePicked(have: Upload[], add: Upload[], max?: number): { list: Upload[]; added: number; over: boolean } {
  const seen = new Set(have.map((u) => u.name))
  const fresh = add.filter((u) => !seen.has(u.name) && seen.add(u.name))
  const list = [...have, ...fresh]
  return max !== undefined && list.length > max ? { list: have, added: 0, over: true } : { list, added: fresh.length, over: false }
}

/** Недавние и избранные места только для записи: в «Куда сохранить» корень `ro` не годится. */
export function writablePlaces<T extends { root: string }>(roots: FsRoot[], list: T[]): T[] {
  const rw = new Set(roots.filter((r) => r.mode === 'rw').map((r) => r.id))
  return list.filter((p) => rw.has(p.root))
}
