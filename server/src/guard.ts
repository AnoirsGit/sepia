// Единственное место, где путь от человека или из базы превращается в путь на диске (шаг 1г, docs/steps/01d-paths-guard.md).
// Всё, что читает или пишет под корнем (результаты, загрузки, отдача файлов, zip, интерфейс), идёт через resolveIn
// и openNew. Проверок «resolve + startsWith» в других файлах нет нарочно.
//
// Что защищаем:
//  1. Лексика: абсолютный путь, «..», «.», пустые части, «\», NUL и управляющие символы — отказ до диска.
//  2. Симлинки: берётся realpath самого глубокого существующего предка, остаток (ещё не созданный) присоединяется.
//     Итог обязан лежать внутри realpath(корня) на границе части пути: «/root2» не «внутри» «/root».
//  3. Висячий симлинк (ссылка в никуда) — отказ: создание по нему вышло бы наружу.
//  4. Исключения: части пути с точки (.ssh, .git, .env) не читаются и не пишутся — ни в запросе, ни после раскрытия ссылок.
//  5. Запись — только O_EXCL|O_NOFOLLOW (`wx`): существующий файл и симлинк на месте имени не затираются.
//
// От чего НЕ защищаем (гонка TOCTOU: проверили → подменили → использовали):
//  - Между проверкой и open() кто-то с правом записи в корень может заменить папку на симлинк. Для самого файла
//    это закрыто O_EXCL|O_NOFOLLOW, для папок над ним — нет. Мы проверяем ещё раз после open (по тому же дескриптору):
//    если файл оказался вне корня, бросаем escape и НЕ удаляем (guard ничего не удаляет), сообщая, где он лёг.
//  - Чтение: между resolveIn и открытием файла подмена тоже возможна; отдаётся уже раскрытый путь без ссылок.
//  Это годится для одного пользователя на своём компьютере: чужих процессов, пишущих в корень, нет. Полная защита —
//  openat2(RESOLVE_BENEATH) или chroot, Node их не даёт.
//  - Хардлинки на файлы вне корня guard не видит (создать их может только тот, у кого есть доступ и к цели).
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs'
import { link, lstat, mkdir, open, readFile, realpath, stat, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'

export type GuardCode = 'bad_path' | 'escape' | 'excluded' | 'not_found' | 'exists' | 'readonly'

export class GuardError extends Error {
  code: GuardCode
  constructor(code: GuardCode, message: string) {
    super(message)
    this.code = code
  }
}

export type Mode = 'read' | 'write' | 'mkdir'

export interface Resolved {
  /** Корень без ссылок: realpath(root). */
  root: string
  /** Полный путь без ссылок. Для записи и mkdir хвост может ещё не существовать. */
  real: string
  /** Части пути относительно корня (как в запросе). */
  parts: string[]
}

export interface GuardOptions {
  /** Часть пути запрещена, если вернёт true. По умолчанию — всё, что начинается с точки. */
  exclude?: (segment: string) => boolean
}

const CONTROL = /[\u0000-\u001f\u007f]/
const dotfile = (s: string) => s.startsWith('.')

/** Лексическая проверка: что бы ни лежало на диске, такой путь не принимается. Пустая строка — сам корень. */
export function splitRel(rel: string, opts: GuardOptions = {}): string[] {
  const exclude = opts.exclude ?? dotfile
  if (typeof rel !== 'string') throw new GuardError('bad_path', 'Путь должен быть строкой.')
  if (CONTROL.test(rel)) throw new GuardError('bad_path', 'В пути есть NUL или управляющие символы.')
  if (rel.includes('\\')) throw new GuardError('bad_path', 'Части пути разделяются «/», а не «\\».')
  if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.startsWith('~')) throw new GuardError('bad_path', 'Путь должен быть относительным, без «/», «~» и диска в начале.')
  if (rel === '') return []
  const parts = rel.split('/')
  if (parts.includes('..')) throw new GuardError('bad_path', '«..» в пути нельзя.')
  if (parts.some((p) => p === '' || p === '.')) throw new GuardError('bad_path', 'В пути пустая часть или «.».')
  if (parts.some(exclude)) throw new GuardError('excluded', 'Скрытые файлы и папки (с точки) недоступны.')
  return parts
}

/** Внутри корня на границе части пути: «/root2» не проходит за «/root». */
function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** После раскрытия ссылок: части относительно корня тоже не должны быть исключёнными (ссылка `a` → `.git`). */
function checkReal(root: string, real: string, opts: GuardOptions): void {
  if (!inside(root, real)) throw new GuardError('escape', 'Путь ведёт за пределы папки (симлинк?).')
  const exclude = opts.exclude ?? dotfile
  const tail = real.slice(root.length).split(sep).filter(Boolean)
  if (tail.some(exclude)) throw new GuardError('excluded', 'Скрытые файлы и папки (с точки) недоступны.')
}

const notFound = () => new GuardError('not_found', 'Файла нет.')
const enoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT' || (e as NodeJS.ErrnoException)?.code === 'ENOTDIR'

/** Нужное для записи; ro-корень пишется только через guard, который об этом не знает — режим проверяет вызывающий (roots.ts). */
export async function resolveIn(root: string, rel: string, mode: Mode, opts: GuardOptions = {}): Promise<Resolved> {
  const parts = splitRel(rel, opts)
  let realRoot: string
  try {
    realRoot = await realpath(root)
  } catch (e) {
    if (!enoent(e)) throw e
    if (mode === 'read') throw notFound()
    await mkdir(root, { recursive: true }) // сам корень — настройка владельца, он доверенный
    realRoot = await realpath(root)
  }
  // Идём от полного пути вверх до первого существующего предка, остальное — «хвост», которого ещё нет.
  let cut = parts.length
  let anchor = realRoot
  for (; cut > 0; cut--) {
    const candidate = join(realRoot, ...parts.slice(0, cut))
    try {
      anchor = await realpath(candidate)
      break
    } catch (e) {
      if (!enoent(e)) throw e
      try {
        if ((await lstat(candidate)).isSymbolicLink()) throw new GuardError('escape', 'Висячий симлинк в пути.')
      } catch (e2) {
        if (e2 instanceof GuardError) throw e2
        if (!enoent(e2)) throw e2
      }
    }
  }
  if (cut === 0) anchor = realRoot
  const real = join(anchor, ...parts.slice(cut))
  checkReal(realRoot, real, opts)
  if (mode === 'read' && cut < parts.length) throw notFound()
  return { root: realRoot, real, parts }
}

/** То же для синхронных мест (план имён зовёт «занято ли» в цикле). Только 'read'. */
export function resolveInSync(root: string, rel: string, opts: GuardOptions = {}): Resolved {
  const parts = splitRel(rel, opts)
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch (e) {
    if (!enoent(e)) throw e
    throw notFound()
  }
  const candidate = join(realRoot, ...parts)
  let real: string
  try {
    real = realpathSync(candidate)
  } catch (e) {
    if (!enoent(e)) throw e
    try {
      if (lstatSync(candidate).isSymbolicLink()) throw new GuardError('escape', 'Висячий симлинк в пути.')
    } catch (e2) {
      if (e2 instanceof GuardError) throw e2
    }
    throw notFound()
  }
  checkReal(realRoot, real, opts)
  return { root: realRoot, real, parts }
}

/** Занят ли путь. Всё, что не пустое место (в том числе ссылка наружу), считается занятым — безопаснее. */
export function takenIn(root: string, rel: string, opts: GuardOptions = {}): boolean {
  try {
    resolveInSync(root, rel, opts)
    return true
  } catch (e) {
    if (e instanceof GuardError && e.code === 'not_found') return existsSync(join(root, ...splitRel(rel, opts)))
    return true
  }
}

/** Путь к обычному файлу для чтения; нет файла или это папка — not_found. */
export async function readablePath(root: string, rel: string, opts: GuardOptions = {}): Promise<string> {
  const { real } = await resolveIn(root, rel, 'read', opts)
  let s
  try {
    s = await stat(real)
  } catch {
    throw notFound()
  }
  if (!s.isFile()) throw notFound()
  return real
}

/** Создать папку (и недостающих родителей) под корнем. Существующая — не ошибка. Возвращает путь без ссылок. */
export async function mkdirIn(root: string, rel: string, opts: GuardOptions = {}): Promise<string> {
  const { real, root: realRoot } = await resolveIn(root, rel, 'mkdir', opts)
  await mkdir(real, { recursive: true })
  checkReal(realRoot, await realpath(real), opts) // подмену во время mkdir ловим тут
  return real
}

export interface Created {
  handle: FileHandle
  real: string
}

/** Создаёт новый файл (флаги O_EXCL|O_NOFOLLOW): готовое никогда не затирается, занято — GuardError('exists'). */
export async function openNew(root: string, rel: string, opts: GuardOptions = {}): Promise<Created> {
  const parts = splitRel(rel, opts)
  if (parts.length === 0) throw new GuardError('bad_path', 'Нужно имя файла.')
  const dir = await resolveIn(root, parts.slice(0, -1).join('/'), 'mkdir', opts)
  await mkdir(dir.real, { recursive: true })
  const { real, root: realRoot } = await resolveIn(root, rel, 'write', opts)
  let handle: FileHandle
  try {
    handle = await open(real, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new GuardError('exists', 'Файл уже есть, перезаписывать нельзя.')
    if (code === 'ELOOP') throw new GuardError('escape', 'На месте файла симлинк.')
    throw e
  }
  try {
    checkReal(realRoot, await realpath(real), opts) // папку над файлом могли подменить после проверки
  } catch (e) {
    await handle.close()
    if (e instanceof GuardError) throw new GuardError('escape', `Файл создан вне папки (${real}): путь подменили во время записи. guard ничего не удаляет, уберите вручную.`)
    throw e
  }
  return { handle, real }
}

/** Как openNew, но занятое имя не ошибка: перед расширением ставится -2, -3, … Возвращает и итоговый относительный путь. */
export async function openUnique(root: string, rel: string, opts: GuardOptions = {}, maxTries = 100): Promise<Created & { rel: string }> {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/.exec(rel.split('/').pop() ?? '')
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : ''
  const base = m?.[1] ?? rel
  const ext = m?.[2] ?? ''
  for (let n = 1; n <= maxTries; n++) {
    const candidate = n === 1 ? rel : `${dir}${base}-${n}${ext}`
    try {
      return { ...(await openNew(root, candidate, opts)), rel: candidate }
    } catch (e) {
      if (!(e instanceof GuardError && e.code === 'exists')) throw e
    }
  }
  throw new GuardError('exists', 'Не нашлось свободного имени.')
}

export interface Placed {
  real: string
  /** Итоговый путь от корня: тот, что просили, или с -2, -3, … */
  rel: string
  /** Файл с таким содержимым под этим именем уже лежал — ничего не писали. */
  reused: boolean
}

/**
 * Положить готовый файл так, чтобы повтор той же записи не плодил копий (шаг 3, «щель» между «сделал» и «записал»).
 *
 * Воркер мог умереть в трёх местах: до записи файла, посреди неё и после — но до записи «шаг готов» в базу. Следующий
 * воркер придёт сюда с теми же байтами и тем же именем. Поэтому:
 *  - имя занято файлом с ТЕМ ЖЕ содержимым → это он и есть (наш же с прошлой попытки): берём его, `reused`;
 *  - имя занято другим файлом → чужое не затираем, пробуем -2, -3, … (как openUnique);
 *  - имя свободно → пишем во временный файл рядом (с точки: guard такие не показывает и не отдаёт) и ставим под
 *    настоящее имя жёсткой ссылкой. `link` не затирает занятое имя и происходит целиком или никак: под настоящим
 *    именем не бывает половины файла, даже если процесс убили посреди записи.
 * Временный файл называется по имени результата, поэтому повтор перезаписывает его же, а не копит мусор.
 * Диск без жёстких ссылок (exFAT, часть сетевых) — запись напрямую с O_EXCL, как раньше.
 */
export async function placeOnce(root: string, rel: string, bytes: Uint8Array, opts: GuardOptions = {}, maxTries = 100): Promise<Placed> {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/.exec(rel.split('/').pop() ?? '')
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : ''
  const base = m?.[1] ?? rel
  const ext = m?.[2] ?? ''
  for (let n = 1; n <= maxTries; n++) {
    const candidate = n === 1 ? rel : `${dir}${base}-${n}${ext}`
    const parts = splitRel(candidate, opts)
    if (parts.length === 0) throw new GuardError('bad_path', 'Нужно имя файла.')
    const parent = await resolveIn(root, parts.slice(0, -1).join('/'), 'mkdir', opts)
    await mkdir(parent.real, { recursive: true })
    const { real, root: realRoot } = await resolveIn(root, candidate, 'write', opts)
    for (;;) {
      let there
      try { there = await lstat(real) } catch (e) { if (!enoent(e)) throw e }
      if (there) {
        if (there.isFile() && there.size === bytes.length && Buffer.compare(await readFile(real), bytes) === 0) return { real, rel: candidate, reused: true }
        break // занято другим — следующее имя
      }
      const part = join(dirname(real), `.${basename(real)}.part`)
      const h = await open(part, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644)
      try {
        await h.writeFile(bytes)
        await h.sync() // сначала байты на диске, потом имя: иначе после сбоя питания под именем мог бы оказаться пустой файл
      } finally {
        await h.close()
      }
      try {
        await link(part, real)
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        await unlink(part).catch(() => {})
        if (code === 'EEXIST') continue // имя заняли, пока писали: смотрим, чем
        if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS' || code === 'EXDEV') {
          const created = await openUnique(root, candidate, opts, maxTries)
          try { await created.handle.writeFile(bytes) } finally { await created.handle.close() }
          return { real: created.real, rel: created.rel, reused: false }
        }
        throw e
      }
      await unlink(part).catch(() => {})
      try {
        checkReal(realRoot, await realpath(real), opts) // папку над файлом могли подменить после проверки
      } catch (e) {
        if (e instanceof GuardError) throw new GuardError('escape', `Файл создан вне папки (${real}): путь подменили во время записи. guard ничего не удаляет, уберите вручную.`)
        throw e
      }
      return { real, rel: candidate, reused: false }
    }
  }
  throw new GuardError('exists', 'Не нашлось свободного имени.')
}
