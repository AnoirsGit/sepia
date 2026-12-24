// Куда и под каким именем класть результаты. Чистый модуль: ни диска, ни часов, ни базы — всё приходит
// параметрами (занято ли имя, который час, номер прогона), поэтому тесты детерминированы.
import type { NewRun, OutputPlan, Pipeline, SaveOptions } from '../../shared/types.ts'
import { fsBase, isFsItem } from './fsitems.ts'
import type { Root } from './roots.ts'

const PLACEHOLDERS = ['name', 'variant', 'pipeline', 'seq', 'date', 'time', 'run'] as const
const MAX_DEPTH = 6
const MAX_NAME = 120 // длина имени файла без расширения
const CONTROL = /[\u0000-\u001f\u007f]/
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g // нельзя в имени файла на Windows и Linux
const MODEL_EXT = /\.(pth|pt|safetensors|gguf)$/i

/** Шаблон по умолчанию: с сравнением различает модели, без него — пайплайны. */
export const defaultPattern = (hasVary: boolean) => (hasVary ? '{name}__{variant}' : '{name}__{pipeline}')

/** Ошибки папки; пусто — годна. Папка относительная: `клиент/баннеры`. */
export function validateDir(dir: string | undefined): string[] {
  if (dir === undefined) return []
  if (typeof dir !== 'string') return ['save.dir должна быть строкой']
  const d = dir.trim()
  if (d === '') return []
  if (CONTROL.test(d)) return ['save.dir: в пути есть управляющие символы']
  if (d.startsWith('/') || /^[a-zA-Z]:/.test(d) || d.startsWith('~')) return ['save.dir: путь должен быть внутри корня результатов, без «/» или диска в начале']
  if (d.includes('\\')) return ['save.dir: части пути разделяются «/», а не «\\»']
  const parts = d.split('/')
  if (parts.includes('..')) return ['save.dir: «..» в пути нельзя — выйти за корень результатов не получится']
  if (parts.some((p) => p === '' || p === '.')) return ['save.dir: в пути пустая часть или «.» (двойной «/»?)']
  if (parts.some((p) => /[:*?"<>|]/.test(p))) return ['save.dir: в названии папки есть символы, которых нет в именах файлов (: * ? " < > |)']
  if (parts.length > MAX_DEPTH) return [`save.dir: папок вложено ${parts.length}, а можно не больше ${MAX_DEPTH}`]
  if (parts.some((p) => p.length > 100)) return ['save.dir: название папки длиннее 100 символов']
  return []
}

/** Ошибки шаблона; пусто — годен. */
export function validatePattern(pattern: string | undefined): string[] {
  if (pattern === undefined) return []
  if (typeof pattern !== 'string') return ['save.pattern должен быть строкой']
  if (pattern.trim() === '') return ['save.pattern пустой']
  if (pattern.includes('/') || pattern.includes('\\')) return ['save.pattern: «/» в шаблоне нельзя — папку задают отдельно, в save.dir']
  if (CONTROL.test(pattern)) return ['save.pattern: в шаблоне есть управляющие символы']
  const errors: string[] = []
  for (const m of pattern.matchAll(/\{([^{}]*)\}/g)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(m[1]!)) errors.push(`save.pattern: неизвестная подстановка «{${m[1]}}» (есть: ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')})`)
  }
  const stripped = pattern.replace(/\{[^{}]*\}/g, '')
  if (/[{}]/.test(stripped)) errors.push('save.pattern: скобки «{» и «}» должны стоять парами вокруг подстановки')
  return errors
}

/** Корень для записи: нет в списке или `ro` — отказ. Без списка (чистые тесты имён) корень не проверяется. */
export function validateRoot(root: unknown, roots?: Root[]): string[] {
  if (root === undefined) return []
  if (typeof root !== 'string') return ['save.root должен быть строкой']
  if (!roots) return []
  const r = roots.find((x) => x.id === root)
  if (!r) return [`save.root: нет корня «${root}» (есть: ${roots.map((x) => x.id).join(', ')})`]
  if (r.mode !== 'rw') return [`save.root: корень «${root}» только для чтения — писать туда нельзя`]
  return []
}

export function validateSave(save: SaveOptions | undefined, roots?: Root[]): string[] {
  if (save === undefined) return []
  if (typeof save !== 'object' || save === null || Array.isArray(save)) return ['save должен быть объектом { root, dir, pattern, onTaken }']
  const errors = [...validateRoot(save.root, roots), ...validateDir(save.dir), ...validatePattern(save.pattern)]
  if (save.onTaken !== undefined && save.onTaken !== 'suffix' && save.onTaken !== 'skip') errors.push('save.onTaken: «suffix» или «skip»')
  return errors
}

/** Папка в нормальном виде: без пробелов по краям, пустая — корень. */
export const cleanDir = (dir: string | undefined) => (dir ?? '').trim()

/** Безопасное для файла: опасные символы → «_», края без пробелов и точек, длина ограничена. */
export function safeName(s: string): string {
  const cleaned = s.replace(UNSAFE, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, MAX_NAME).replace(/[\s.]+$/g, '')
  return cleaned || 'файл'
}

const stripExt = (name: string) => name.replace(/\.[A-Za-z0-9]{1,5}$/, '')

export interface PlanInput {
  pipeline: Pipeline
  req: NewRun
  /** Исходное имя загруженного файла по имени у нас; нет записи — undefined (берётся имя на диске). */
  originalOf: (item: string) => string | undefined
  /** Занят ли путь от корня на диске. Пустой корень — всё свободно. */
  taken: (path: string) => boolean
  now: Date
  runId?: string // прогона ещё нет — {run} станет «новый»
  root: string // как показать корень в ответе
  rootId?: string
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Что подставить вместо {name}: «cat» из загруженного cat.png; для сидов — seed-42; для строк текста (шаг 9б) — номер
 * строки, line-01: сама строка в имя файла не идёт (она бывает длинной, с «/» и просто личной).
 */
function itemName(p: Pipeline, item: string | number, i: number, count: number, originalOf: PlanInput['originalOf']): string {
  const type = p.params.find((x) => x.name === p.each?.param)?.type
  if (type === 'text') return `line-${String(i + 1).padStart(String(count).length, '0')}`
  if (typeof item === 'number' || type === 'seed') return `seed-${item}`
  if (isFsItem(item)) return stripExt(fsBase(item)) // вход с этого ПК: имя самого файла, не «fs:корень/…»
  return stripExt(originalOf(item) ?? item)
}

export function planOutputs(inp: PlanInput): OutputPlan {
  const { pipeline: p, req } = inp
  const vary = req.vary
  const pattern = req.save?.pattern ?? defaultPattern(!!vary)
  const dir = cleanDir(req.save?.dir)
  // Пайплайн-команда сама называет расширение своего файла (`runner.ext`: wav, txt…); у графа ComfyUI — по виду.
  const ext = p.runner?.ext ?? (p.kind === 'video' ? 'mp4' : 'png')
  // Файлы прогона: свой список items, а нет его — значение each-параметра из params (один файл).
  let items: Array<string | number> = req.items ?? []
  if (items.length === 0) {
    const own = p.each ? req.params?.[p.each.param] ?? p.params.find((x) => x.name === p.each!.param)?.default : undefined
    items = [own ?? 'результат']
  }
  const values: Array<string | number | null> = vary ? vary.values : [null]
  const date = `${inp.now.getFullYear()}-${pad(inp.now.getMonth() + 1)}-${pad(inp.now.getDate())}`
  const time = `${pad(inp.now.getHours())}-${pad(inp.now.getMinutes())}`
  const run = inp.runId ? inp.runId.slice(0, 8) : 'новый'

  const warnings: string[] = []
  const used = new Set<string>()
  const files: OutputPlan['files'] = []
  items.forEach((item, i) => {
    values.forEach((value, v) => {
      const seq = i * values.length + v + 1 // та же формула, что в docs/architecture.md
      const variant = value === null ? '' : typeof value === 'string' ? value.replace(MODEL_EXT, '') : String(value)
      const subst: Record<string, string> = {
        name: itemName(p, item, i, items.length, inp.originalOf), variant, pipeline: p.id, seq: String(seq), date, time, run,
      }
      const base = safeName(pattern.replace(/\{(\w+)\}/g, (_m, k: string) => (subst[k] ?? '').replace(UNSAFE, '_')))
      const join = (n: string) => (dir ? `${dir}/${n}.${ext}` : `${n}.${ext}`)
      let path = join(base)
      // skip: занятое на диске не обходим суффиксом, шаг пропускается; повтор внутри одного прогона всё равно получает -2.
      const onDisk = !used.has(path) && inp.taken(path)
      if (onDisk && req.save?.onTaken === 'skip') {
        used.add(path)
        warnings.push(`Имя «${path.split('/').pop()}» уже есть на диске: шаг будет пропущен (save.onTaken = skip).`)
        files.push({ item, variant: value, path, skip: true })
        return
      }
      if (used.has(path) || inp.taken(path)) {
        let n = 2
        while (used.has(join(`${base}-${n}`)) || inp.taken(join(`${base}-${n}`))) n++
        const why = used.has(path) ? 'уже есть в этом прогоне' : 'уже есть на диске'
        warnings.push(`Имя «${path.split('/').pop()}» ${why}: файл будет «${join(`${base}-${n}`).split('/').pop()}», готовое не затирается.`)
        path = join(`${base}-${n}`)
      }
      used.add(path)
      files.push({ item, variant: value, path })
    })
  })
  return { root: inp.root, ...(inp.rootId ? { rootId: inp.rootId } : {}), files, warnings }
}
