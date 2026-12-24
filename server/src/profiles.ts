// Команда от клиента (шаг 9д): что вообще можно попросить. Профили — как корни (roots.ts): задаёт их только владелец,
// файлом `~/.config/sepia/commands.json` (другой путь — SEPIA_COMMANDS); по сети профиль не добавить и не расширить.
// Файла нет — команды выключены.
//
// Чего профиль не даёт: это не песочница. Разрешённый интерпретатор выполнит любой код с правами владельца. Профиль
// ограничивает, что можно попросить по HTTP, — от ошибки клиента и от чужой страницы, а не от злого умысла того, кто уже
// пишет в разрешённые папки.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { z } from 'zod'
import type { CommandProfile, CommandSpec, NewCommand } from '../../shared/types.ts'
import type { Catalog, LoadedPipeline } from './pipelines.ts'

/** Имя «пайплайна» у прогонов-команд клиента. Папкой в каталоге занять его нельзя (pipelines.ts). */
export const COMMAND_ID = 'command'

export class CommandsError extends Error {}

const profileSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_-]{1,32}$/, 'латиница, цифры, «-» и «_», до 32 знаков'),
  label: z.string().min(1).max(200).optional(),
  programs: z.array(z.string().min(1)).min(1),
  cwd: z.array(z.string().min(1)).min(1),
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*\*?$/, 'имя переменной или начало имени со «*»')).default([]),
  maxSeconds: z.number().int().positive().max(7 * 86400),
  maxVramGb: z.number().nonnegative().default(0),
  maxCredits: z.number().int().positive().optional(),
})

const expand = (p: string, home: string) => (p === '~' || p.startsWith('~/') ? join(home, p.slice(1)) : p)
const real = (p: string) => { try { return realpathSync(p) } catch { return normalize(p) } }
const bare = (p: string) => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p)

/** Эти имена меняют, что за код выполнится, или подделывают метки sepia: профилем их не открыть. */
const forbidden = (name: string) => name === 'PATH' || name.startsWith('LD_') || name.startsWith('SEPIA_')
/** Накрывает ли образец профиля запрещённое имя: «L*» пустил бы LD_PRELOAD. */
const opensForbidden = (pattern: string) => {
  if (!pattern.endsWith('*')) return forbidden(pattern)
  const head = pattern.slice(0, -1)
  return forbidden(head) || ['PATH', 'LD_', 'SEPIA_'].some((x) => x.startsWith(head))
}

export function validateProfiles(list: unknown, home = homedir(), source = 'commands.json'): CommandProfile[] {
  if (!Array.isArray(list)) throw new CommandsError(`${source}: ожидался список профилей.`)
  const seen = new Set<string>()
  return list.map((raw, i) => {
    const got = profileSchema.safeParse(raw)
    if (!got.success) throw new CommandsError(`${source}, профиль №${i + 1}: ${got.error.issues.map((x) => `${x.path.join('.') || 'корень'}: ${x.message}`).join('; ')}`)
    const p = got.data
    const at = `${source}, профиль «${p.id}»`
    if (seen.has(p.id)) throw new CommandsError(`${at}: id встречается дважды.`)
    seen.add(p.id)
    const place = (raw: string, what: string): string => {
      const path = normalize(expand(raw, home))
      if (!isAbsolute(path)) throw new CommandsError(`${at}: ${what} «${raw}» — нужен абсолютный путь или «~/…».`)
      const r = real(bare(path))
      if (r === sep || r === real(home)) throw new CommandsError(`${at}: ${what} «${raw}» — слишком широко: корень диска и домашняя папка целиком не годятся.`)
      return path
    }
    for (const e of p.env) if (opensForbidden(e)) throw new CommandsError(`${at}: переменную «${e}» открыть нельзя (PATH, LD_*, SEPIA_*).`)
    return {
      id: p.id, label: p.label ?? p.id, programs: p.programs.map((x) => place(x, 'программа')), cwd: p.cwd.map((x) => bare(place(x, 'папка'))),
      env: p.env, maxSeconds: p.maxSeconds, maxVramGb: p.maxVramGb, maxCredits: p.maxCredits ?? p.maxSeconds,
    }
  })
}

export function loadProfiles(env: Record<string, string | undefined>, home = homedir()): CommandProfile[] {
  const file = env.SEPIA_COMMANDS ? expand(env.SEPIA_COMMANDS, home) : join(home, '.config', 'sepia', 'commands.json')
  if (!existsSync(file)) return []
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
    throw new CommandsError(`${file}: не разобрать JSON (${e instanceof Error ? e.message : e}).`)
  }
  return validateProfiles(parsed, home, file)
}

// Один аргумент ядро Linux берёт до 128 КБ (MAX_ARG_STRLEN), а кириллица — два байта на знак: предел с запасом, чтобы
// отказ был нашим и до очереди.
const text = z.string().max(60_000).refine((s) => !s.includes('\0'), 'нулевой байт в строке')
const requestSchema = z.strictObject({
  profile: z.string(),
  argv: z.array(text).min(1).max(256),
  cwd: text,
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), text).optional(),
  label: z.string().max(200).optional(),
  timeoutSeconds: z.number().int().positive().optional(),
  estSeconds: z.number().int().positive().optional(),
  vramGb: z.number().nonnegative().optional(),
  budgetCredits: z.number().int().nonnegative().optional(),
})

export type Parsed = { spec: CommandSpec; budgetCredits?: number } | { error: 'bad_params' | 'command_not_allowed'; message: string }

/** Тело `POST /commands` → что запускать, с подставленными умолчаниями и проверенное по профилю. */
export function parseCommand(profiles: CommandProfile[], body: unknown): Parsed {
  const got = requestSchema.safeParse(body)
  if (!got.success) return { error: 'bad_params', message: got.error.issues.map((x) => `${x.path.join('.') || 'тело'}: ${x.message}`).join('; ') }
  const b: NewCommand = got.data
  if (!isAbsolute(b.argv[0]!)) return { error: 'bad_params', message: 'argv.0: программа — абсолютным путём, PATH не просматривается' }
  if (!isAbsolute(b.cwd)) return { error: 'bad_params', message: 'cwd: нужен абсолютный путь' }
  const p = profiles.find((x) => x.id === b.profile)
  if (!p) return { error: 'command_not_allowed', message: `Профиля «${b.profile}» нет (есть: ${profiles.map((x) => x.id).join(', ')}).` }
  const timeoutSeconds = b.timeoutSeconds ?? p.maxSeconds
  const estSeconds = b.estSeconds ?? Math.min(60, timeoutSeconds)
  if (estSeconds > timeoutSeconds) return { error: 'bad_params', message: `estSeconds: оценка ${estSeconds} с больше срока ${timeoutSeconds} с` }
  const spec: CommandSpec = { profile: b.profile, argv: b.argv, cwd: b.cwd, env: b.env ?? {}, label: b.label ?? '', timeoutSeconds, estSeconds, vramGb: b.vramGb ?? 0 }
  const why = notAllowed(profiles, spec) ?? ((b.budgetCredits ?? 0) > p.maxCredits ? `budgetCredits больше ${p.maxCredits}` : null)
  if (why) return { error: 'command_not_allowed', message: `Профиль «${p.id}» не разрешает: ${why}.` }
  return { spec, ...(b.budgetCredits === undefined ? {} : { budgetCredits: b.budgetCredits }) }
}

/**
 * Почему команду нельзя; null — можно. Зовут двое: сервер при постановке и воркер перед самым запуском — пока прогон
 * ждал, профиль могли сузить, а папку подменить ссылкой.
 */
export function notAllowed(profiles: CommandProfile[], c: CommandSpec): string | null {
  const p = profiles.find((x) => x.id === c.profile)
  if (!p) return `профиля «${c.profile}» больше нет`
  const program = c.argv[0]!
  // Ссылку программы не раскрываем: `venv/bin/python` — ссылка, и звать её надо именно по этому имени. Но «..» в пути —
  // отказ: иначе «разрешённая папка/../../bin/sh» прошла бы проверку по началу строки.
  if (normalize(program) !== program || !p.programs.some((x) => (x.endsWith(sep) ? program.startsWith(x) && program !== x : program === x))) return `программу «${program}»`
  try { if (!statSync(program).isFile()) return `программу «${program}»: это не файл` } catch { return `программу «${program}»: такого файла нет` }
  let cwd: string
  try { cwd = realpathSync(c.cwd); if (!statSync(cwd).isDirectory()) return `cwd «${c.cwd}»: это не папка` } catch { return `cwd «${c.cwd}»: такой папки нет` }
  if (!p.cwd.some((x) => { const r = real(x); return cwd === r || cwd.startsWith(r + sep) })) return `папку «${c.cwd}»`
  for (const name of Object.keys(c.env)) {
    if (forbidden(name) || !p.env.some((e) => (e.endsWith('*') ? name.startsWith(e.slice(0, -1)) : name === e))) return `переменную «${name}»`
  }
  if (c.timeoutSeconds > p.maxSeconds) return `срок ${c.timeoutSeconds} с, можно до ${p.maxSeconds}`
  if (c.vramGb > p.maxVramGb) return `${c.vramGb} ГБ памяти карты, можно до ${p.maxVramGb}`
  return null
}

/** Что программа получает от воркера. Остальное окружение (адрес базы, ключи) — не её дело. */
const INHERIT = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']
export function childEnv(c: CommandSpec, own: Record<string, string | undefined> = process.env): Record<string, string> {
  const base = Object.fromEntries(INHERIT.flatMap((k) => (own[k] === undefined ? [] : [[k, own[k]!]])))
  return { ...base, ...c.env }
}

/**
 * Что исполняет прогон: пайплайн из каталога, а у команды клиента — описание, собранное из самого прогона. Так цена,
 * бронь, отпечаток согласия, память карты и выбор исполнителя работают для неё тем же кодом.
 */
export function runnableOf(catalog: Catalog, input: { pipeline: string; command?: CommandSpec }): LoadedPipeline | undefined {
  const c = input.command
  if (input.pipeline !== COMMAND_ID || !c) return catalog.items.get(input.pipeline)
  return {
    pipeline: {
      id: COMMAND_ID, title: c.label || 'Команда', description: '', kind: 'tool', params: [], output: { node: 'job', input: 'out' },
      runner: { kind: 'command', argv: c.argv, ext: '' }, vramGb: c.vramGb, estSeconds: c.estSeconds, models: [],
    },
    workflow: {},
    command: c,
  }
}
