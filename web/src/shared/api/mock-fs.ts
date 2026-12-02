// Подделка проводника (шаг 1д): несколько корней с папками и «файлами» в памяти. Превью — картинки из web/public/demo,
// поэтому в макете без сервера видно настоящие миниатюры. Правила те же, что у сервера: ro не пишется, скрытого нет,
// выше корня не выйти, больше 1000 записей — «показаны не все».
import type { FsEntry, FsListing, FsRoot, Place, Places } from '@contract'
import { ApiFail } from './errors'

interface MFile { name: string; kind: 'image' | 'video'; size: number; mtime: number; demo: string }
interface MDir { dirs: Map<string, MDir>; files: MFile[]; mtime: number }

const DEMO = [
  'portrait-orig.jpg', 'portrait-photo.jpg', 'portrait-oil.jpg', 'portrait-anime.jpg', 'portrait-comic.jpg',
  'portrait-cyberpunk.jpg', 'portrait-sketch.jpg', 'portrait-watercolor.jpg', 'portrait-3d.jpg', 'chart-orig.png', 'fractal-orig.png',
]
const demoAt = (i: number) => `/demo/${DEMO[i % DEMO.length]}`
const MIN = 60_000
const DAY = 24 * 60 * MIN

export interface MockFs {
  roots(): FsRoot[]
  list(root: string, path: string, sort?: 'name' | 'new'): FsListing
  mkdir(root: string, path: string): void
  thumbUrl(root: string, path: string): string
  /** Есть ли такая папка или файл (для проверки `fs:`-входов подделкой). */
  /** Все файлы корня рекурсивно с путём и временем (для ленты результатов ComfyUI). */
  walk(root: string): Array<{ path: string; folder: string; name: string; kind: 'image' | 'video'; size: number; mtime: number }>
  stat(root: string, path: string): { kind: 'dir' | 'image' | 'video'; size: number; mtime: number } | null
  /** Файлы папки по имени (для раскрытия папки в items). */
  files(root: string, path: string): string[]
  writable(root: string): boolean
  has(root: string): boolean
  places(recent: Places['recent']): Places
  addPlace(root: string, path: string, label?: string): Place
  deletePlace(id: string): void
}

export function createMockFs(now: () => number): MockFs {
  const t0 = now()
  const mk = (mtime: number): MDir => ({ dirs: new Map(), files: [], mtime })
  const trees = new Map<string, MDir>()
  const meta: FsRoot[] = [
    { id: 'outputs', label: 'Результаты sepia', mode: 'rw' },
    { id: 'work', label: 'Работа', mode: 'rw' },
    { id: 'photos', label: 'Фото с телефона', mode: 'ro' },
    { id: 'comfy', label: 'ComfyUI output', mode: 'ro' },
  ]
  for (const r of meta) trees.set(r.id, mk(t0 - 3 * DAY))

  const dirAt = (root: string, path: string, create = false): MDir | null => {
    let cur: MDir | null = trees.get(root) ?? null
    if (!cur || path === '') return cur
    for (const part of path.split('/')) {
      let next: MDir | undefined = cur.dirs.get(part)
      if (!next) {
        if (!create) return null
        next = mk(now()); cur.dirs.set(part, next)
      }
      cur = next
    }
    return cur
  }
  const add = (root: string, path: string, names: Array<[string, number, 'image' | 'video']>, ageMin: number) => {
    const d = dirAt(root, path, true)!
    names.forEach(([name, size, kind], i) => d.files.push({ name, kind, size, mtime: t0 - (ageMin + i * 7) * MIN, demo: demoAt(d.files.length + i + name.length) }))
  }
  const seq = (prefix: string, n: number, ext: string, size: number, kind: 'image' | 'video' = 'image'): Array<[string, number, 'image' | 'video']> =>
    Array.from({ length: n }, (_, i) => [`${prefix}${String(i + 1).padStart(4, '0')}.${ext}`, size + i * 13_000, kind])

  add('outputs', 'клиент/баннеры', [['cat__4x-UltraSharp.png', 5_400_000, 'image'], ['cat__upscale.png', 4_100_000, 'image'], ['hero__upscale.png', 6_900_000, 'image']], 90)
  add('outputs', 'клиент/апскейл', seq('look-', 5, 'png', 3_200_000), 400)
  add('outputs', 'личное/видео', [['clip__upscale.mp4', 48_000_000, 'video']], 900)
  add('outputs', 'тесты', seq('t-', 3, 'png', 900_000), 30)
  add('work', 'Заказчик А/исходники', seq('IMG_', 14, 'jpg', 4_800_000), 2000)
  add('work', 'Заказчик А/исходники/RAW-превью', seq('raw-', 6, 'jpg', 2_100_000), 2100)
  add('work', 'Заказчик Б', [['логотип.png', 220_000, 'image'], ['обзор.mp4', 120_000_000, 'video']], 5000)
  add('photos', 'Лето 2026', seq('IMG_', 22, 'jpg', 3_900_000), 12_000)
  add('photos', 'Лето 2026/Море', seq('DSC_', 9, 'jpg', 5_100_000), 12_500)
  add('photos', 'Видео', [['VID_0001.mp4', 220_000_000, 'video'], ['VID_0002.mp4', 80_000_000, 'video']], 14_000)
  add('photos', '', seq('screen-', 4, 'png', 400_000), 60)
  // ComfyUI сам: пачка из четырёх с разрывом в секунды, одиночный файл, пачка в подпапке вчера и свои папки sepia (их лента прячет).
  const burst = (root: string, path: string, names: string[], ageMin: number, gapSec: number, size: number) => {
    const d = dirAt(root, path, true)!
    names.forEach((name, i) => d.files.push({ name, kind: name.endsWith('.mp4') ? 'video' : 'image', size: size + i * 9_000, mtime: t0 - ageMin * MIN - i * gapSec * 1000, demo: demoAt(d.files.length + i + name.length) }))
  }
  burst('comfy', '', ['ComfyUI_00012_.png', 'ComfyUI_00011_.png', 'ComfyUI_00010_.png', 'ComfyUI_00009_.png'], 20, 9, 2_600_000)
  burst('comfy', '', ['ComfyUI_00008_.png'], 95, 0, 2_700_000)
  burst('comfy', 'портреты', ['portrait_00031_.png', 'portrait_00030_.png', 'portrait_00029_.png'], 26 * 60, 14, 3_100_000)
  burst('comfy', 'анимация', ['AnimateDiff_00004.mp4'], 27 * 60, 0, 9_000_000)
  burst('comfy', 'sepia', ['cat__upscale.png', 'hero__upscale.png'], 15, 5, 4_000_000)

  const favourites: Place[] = []
  let favId = 0

  const need = (root: string): FsRoot => {
    const r = meta.find((x) => x.id === root)
    if (!r) throw new ApiFail({ error: 'not_found', message: `Нет корня «${root}».` })
    return r
  }
  /** Тот же разбор пути, что у guard.ts на сервере: «..», пустые части и скрытое — отказ. */
  const clean = (path: string): string => {
    if (path === '') return ''
    const parts = path.split('/')
    if (path.startsWith('/') || path.startsWith('~') || path.includes('\\')) throw new ApiFail({ error: 'bad_params', message: 'Путь должен быть относительным, без «/», «~» и «\\».' })
    if (parts.includes('..')) throw new ApiFail({ error: 'bad_params', message: '«..» в пути нельзя.' })
    if (parts.some((p) => p === '' || p === '.')) throw new ApiFail({ error: 'bad_params', message: 'В пути пустая часть или «.».' })
    if (parts.some((p) => p.startsWith('.'))) throw new ApiFail({ error: 'bad_params', message: 'Скрытые файлы и папки (с точки) недоступны.' })
    return path
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ru', { numeric: true })

  return {
    roots: () => meta.map((r) => ({ ...r })),
    has: (root) => trees.has(root),
    writable: (root) => meta.find((r) => r.id === root)?.mode === 'rw',

    list(root, path, sort = 'name') {
      const r = need(root)
      const d = dirAt(root, clean(path))
      if (!d) throw new ApiFail({ error: 'not_found', message: 'Папки или файла нет.' })
      const dirs: FsEntry[] = [...d.dirs].map(([name, x]) => ({ name, kind: 'dir' as const, size: 0, mtime: new Date(x.mtime).toISOString(), media: x.files.length })).sort(byName)
      const files: FsEntry[] = d.files.map((f) => ({ name: f.name, kind: f.kind, size: f.size, mtime: new Date(f.mtime).toISOString() }))
      files.sort(sort === 'new' ? (a, b) => b.mtime.localeCompare(a.mtime) || byName(a, b) : byName)
      const all = [...dirs, ...files]
      return { root, path, mode: r.mode, entries: all.slice(0, 1000), truncated: all.length > 1000, freeBytes: 186_000_000_000 }
    },

    mkdir(root, path) {
      const r = need(root)
      if (r.mode !== 'rw') throw new ApiFail({ error: 'read_only', message: `Корень «${root}» только для чтения: папку тут не создать.` })
      clean(path)
      if (path === '') throw new ApiFail({ error: 'bad_params', message: 'Нужно имя папки.' })
      if (path.split('/').some((p) => /[:*?"<>|]/.test(p))) throw new ApiFail({ error: 'bad_params', message: 'В названии папки есть символы, которых нет в именах файлов (: * ? " < > |).' })
      if (path.split('/').length > 6) throw new ApiFail({ error: 'bad_params', message: 'Папок вложено больше шести.' })
      dirAt(root, path, true)
    },

    thumbUrl(root, path) {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      const name = path.slice(path.lastIndexOf('/') + 1)
      const f = dirAt(root, dir)?.files.find((x) => x.name === name)
      return f?.demo ?? demoAt(name.length)
    },

    walk(root) {
      const out: ReturnType<MockFs['walk']> = []
      const go = (d: MDir, folder: string) => {
        for (const f of d.files) out.push({ path: folder ? `${folder}/${f.name}` : f.name, folder, name: f.name, kind: f.kind, size: f.size, mtime: f.mtime })
        for (const [n, x] of d.dirs) go(x, folder ? `${folder}/${n}` : n)
      }
      const t = trees.get(root)
      if (t) go(t, '')
      return out
    },

    stat(root, path) {
      if (!trees.has(root)) return null
      const d = dirAt(root, path)
      if (d) return { kind: 'dir', size: 0, mtime: d.mtime }
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      const f = dirAt(root, dir)?.files.find((x) => x.name === path.slice(path.lastIndexOf('/') + 1))
      return f ? { kind: f.kind, size: f.size, mtime: f.mtime } : null
    },

    files: (root, path) => (dirAt(root, path)?.files ?? []).map((f) => f.name).sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })),

    places(recent) {
      return { roots: meta.map((r) => ({ ...r })), favourites: favourites.map((f) => ({ ...f })), recent }
    },
    addPlace(root, path, label) {
      need(root)
      clean(path)
      if (path === '') throw new ApiFail({ error: 'bad_params', message: 'Корень уже в списке мест; в избранное — папка внутри него.' })
      if (!dirAt(root, path)) throw new ApiFail({ error: 'not_found', message: 'Папки или файла нет.' })
      const have = favourites.find((f) => f.root === root && f.path === path)
      const name = (label ?? '').trim() || path.split('/').pop()!
      if (have) { have.label = name; return { ...have } }
      const p: Place = { id: `fav-${++favId}`, root, path, label: name, createdAt: new Date(now()).toISOString() }
      favourites.unshift(p)
      return { ...p }
    },
    deletePlace(id) {
      const i = favourites.findIndex((f) => f.id === id)
      if (i < 0) throw new ApiFail({ error: 'not_found', message: 'Нет такого места.' })
      favourites.splice(i, 1)
    },
  }
}
