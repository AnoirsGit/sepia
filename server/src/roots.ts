// Корни: места на этом компьютере, куда sepia вообще может заглядывать. Задаёт только владелец, файлом
// (~/.config/sepia/roots.json, путь можно сменить env SEPIA_ROOTS); по сети корень не добавить и не расширить.
// Наружу идут id, подпись и режим, абсолютные пути не показываем. Проверки путей внутри корня — в guard.ts.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'

export interface Root {
  id: string
  label: string
  path: string // абсолютный, `~` раскрыт
  mode: 'ro' | 'rw'
}

export interface PublicRoot {
  id: string
  label: string
  mode: 'ro' | 'rw'
}

export const publicRoots = (roots: Root[]): PublicRoot[] => roots.map(({ id, label, mode }) => ({ id, label, mode }))

export const defaultRootsFile = () => join(homedir(), '.config', 'sepia', 'roots.json')

export class RootsError extends Error {}

const expand = (p: string, home: string) => (p === '~' || p.startsWith('~/') ? join(home, p.slice(1)) : p)

/** Корень не может быть этим путём или его предком. Сравнение по границе части пути. */
const sameOrAncestor = (root: string, p: string) => p === root || p.startsWith(root === sep ? root : root + sep)

/** Что нельзя делать корнем: `/`, домашняя папка и всё, внутри чего лежат ключи, настройки и репозитории. */
export function protectedPaths(home: string): string[] {
  return [home, join(home, '.ssh'), join(home, '.config'), join(home, 'Desktop', 'Projects')]
}

function real(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/** Проверка списка; бросает RootsError с понятным сообщением. */
export function validateRoots(list: unknown, home = homedir(), source = 'roots.json'): Root[] {
  if (!Array.isArray(list)) throw new RootsError(`${source}: ожидался список корней [{ id, label, path, mode }].`)
  const seen = new Set<string>()
  const out: Root[] = []
  list.forEach((raw, i) => {
    const at = `${source}, корень №${i + 1}`
    if (typeof raw !== 'object' || raw === null) throw new RootsError(`${at}: ожидался объект { id, label, path, mode }.`)
    const r = raw as Record<string, unknown>
    if (typeof r.id !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(r.id)) throw new RootsError(`${at}: id — латиница, цифры, «-» и «_», до 32 знаков.`)
    if (seen.has(r.id)) throw new RootsError(`${at}: id «${r.id}» встречается дважды.`)
    seen.add(r.id)
    if (r.mode !== 'ro' && r.mode !== 'rw') throw new RootsError(`${at} («${r.id}»): mode — «ro» или «rw».`)
    if (typeof r.path !== 'string' || r.path === '') throw new RootsError(`${at} («${r.id}»): нужен path.`)
    const path = expand(r.path, home)
    if (!isAbsolute(path)) throw new RootsError(`${at} («${r.id}»): path должен быть абсолютным или начинаться с «~/».`)
    const abs = real(path)
    if (abs === sep) throw new RootsError(`${at} («${r.id}»): корнем нельзя делать «/». Выберите узкую папку с медиа.`)
    for (const p of protectedPaths(real(home))) {
      if (sameOrAncestor(abs, p)) {
        throw new RootsError(`${at} («${r.id}»): корнем нельзя делать «${abs}» — внутри него лежит ${p === real(home) ? 'домашняя папка целиком' : `«${p}»`}. Выберите узкую папку с медиа.`)
      }
    }
    out.push({ id: r.id, label: typeof r.label === 'string' && r.label ? r.label : r.id, path, mode: r.mode })
  })
  return out
}

/**
 * Корни из файла; нет файла — два по умолчанию: `outputs` (результаты sepia, запись) и `comfy` (ComfyUI/output,
 * только чтение; без такой папки пропускается). Корень `outputs` есть всегда: нет в файле — берётся OUTPUT_ROOT.
 */
export function loadRoots(env: Record<string, string | undefined>, outputRoot: string, home = homedir()): Root[] {
  const file = env.SEPIA_ROOTS ? expand(env.SEPIA_ROOTS, home) : join(home, '.config', 'sepia', 'roots.json')
  let list: Root[]
  if (existsSync(file)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch (e) {
      throw new RootsError(`${file}: не разобрать JSON (${e instanceof Error ? e.message : e}).`)
    }
    list = validateRoots(parsed, home, file)
  } else {
    const comfy = join(home, 'Desktop', 'ComfyUI', 'output')
    list = validateRoots(
      [{ id: 'outputs', label: 'Результаты sepia', path: outputRoot, mode: 'rw' }, ...(existsSync(comfy) ? [{ id: 'comfy', label: 'ComfyUI output', path: comfy, mode: 'ro' }] : [])],
      home, 'умолчания',
    )
  }
  if (!list.some((r) => r.id === 'outputs')) list.unshift(...validateRoots([{ id: 'outputs', label: 'Результаты sepia', path: outputRoot, mode: 'rw' }], home, 'умолчания'))
  return list
}
