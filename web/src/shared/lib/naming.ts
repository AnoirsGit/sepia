// Куда и под какими именами лягут результаты (docs/contract.md, «Куда сохраняется»).
// Правила живут в одном месте: подделка API и подсказка «Получится» считают имена одним и тем же кодом,
// поэтому разойтись не могут. Настоящий сервер считает так же — тесты ниже фиксируют правила.
import type { NewRun, Pipeline } from '@contract'

export const PLACEHOLDERS = ['name', 'variant', 'pipeline', 'seq', 'date', 'time', 'run'] as const
export type Placeholder = (typeof PLACEHOLDERS)[number]

/** Ошибка разбора: `field` говорит, под каким полем формы её показать. */
export class NamingError extends Error {
  field: 'dir' | 'pattern'
  constructor(field: 'dir' | 'pattern', message: string) {
    super(message)
    this.field = field
  }
}

/** Шаблон по умолчанию: при сравнении различает варианты, без него — пайплайны. */
export const defaultPattern = (compare: boolean) => (compare ? '{name}__{variant}' : '{name}__{pipeline}')

const EXT: Record<Pipeline['kind'], string> = { image: 'png', video: 'mp4', audio: 'wav', tool: 'txt' }
/** Расширение результата: пайплайн-команда называет его сама (`runner.ext`), у графа — по виду, как у сервера. */
export const extensionFor = (p: Pick<Pipeline, 'kind' | 'runner'>) => p.runner?.ext ?? EXT[p.kind]

/** Из имени файла и значения параметра убираем расширение: `cat.png` → `cat`, `4x-UltraSharp.pth` → `4x-UltraSharp`. */
const stripExt = (s: string) => s.replace(/\.[a-z0-9]{1,5}$/i, '')
/** Вход с этого ПК: `fs:<корень>/<путь>` (docs/contract.md, «Папки и файлы»). */
export const isFsItem = (v: unknown): v is string => typeof v === 'string' && v.startsWith('fs:')
/** Подпись входа: у файла с ПК — его имя, у остального — как есть. */
export const itemBase = (item: string | number): string => (isFsItem(item) ? (item.split('/').pop() ?? item) : String(item))

/** Символы, которые нельзя в имени файла, заменяем: путь из значения параметра не должен выйти из папки. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()

export function cleanDir(dir: string | undefined): string {
  const d = (dir ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!d) return ''
  if (d.startsWith('/') || /^[a-z]:/i.test(d)) throw new NamingError('dir', 'Папка: путь должен идти от корня результатов, без «/» в начале.')
  const parts = d.split('/')
  if (parts.some((p) => p === '..')) throw new NamingError('dir', 'Папка: «..» нельзя — выйти за корень результатов не получится.')
  return parts.filter((p) => p && p !== '.').map(safe).join('/')
}

export function checkPattern(pattern: string): void {
  for (const m of pattern.matchAll(/\{([^{}]*)\}/g)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(m[1]!)) {
      throw new NamingError('pattern', `Шаблон: нет подстановки {${m[1]}}. Есть: ${PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}.`)
    }
  }
  if (/[{}]/.test(pattern.replace(/\{[^{}]*\}/g, ''))) throw new NamingError('pattern', 'Шаблон: фигурные скобки не закрыты.')
  if (/[\\/]/.test(pattern)) throw new NamingError('pattern', 'Шаблон: «/» в имени нельзя. Папку выбирают в поле «Папка».')
}

export interface PlanInput {
  req: Pick<NewRun, 'items' | 'vary' | 'save' | 'params' | 'pipelineId'>
  pipeline: Pick<Pipeline, 'id' | 'kind' | 'each' | 'runner'> & { params?: Pipeline['params'] }
  /** Пути, которые уже заняты (от корня): готовые файлы и результаты других прогонов. */
  taken: Iterable<string>
  now: Date
  /** Короткий номер прогона; до запуска его нет, подставляем условный. */
  run: string
  items: Array<string | number>
}

const pad = (n: number) => String(n).padStart(2, '0')
export const dateStamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const timeStamp = (d: Date) => `${pad(d.getHours())}-${pad(d.getMinutes())}`

export function fill(pattern: string, v: Record<Placeholder, string>): string {
  return pattern.replace(/\{(\w+)\}/g, (_, k: Placeholder) => v[k] ?? '')
}

/**
 * Имена для всех шагов: `seq = i × значений + v + 1`, как у шагов в контракте. Занятое не затираем:
 * к имени добавляется `-2`, `-3` — и для файлов, что уже лежат, и для двух шагов одного прогона.
 */
export function planNames({ req, pipeline, taken, now, run, items }: PlanInput): {
  files: Array<{ item: string | number; variant: string | number | null; path: string; skip?: boolean }>
  warnings: string[]
} {
  const dir = cleanDir(req.save?.dir)
  const pattern = req.save?.pattern?.trim() || defaultPattern(!!req.vary)
  checkPattern(pattern)
  const onDisk = new Set(taken)
  const used = new Set(onDisk)
  const inRun = new Set<string>() // что заняли шаги этого же прогона: их суффиксом разводим всегда
  const ext = extensionFor(pipeline)
  // Строки текста (шаг 9б) в имя файла не идут — как у сервера, имя по номеру строки: line-01.
  const lines = pipeline.params?.find((p) => p.name === pipeline.each?.param)?.type === 'text'
  const values: Array<string | number | null> = req.vary ? req.vary.values : [null]
  const files: Array<{ item: string | number; variant: string | number | null; path: string; skip?: boolean }> = []
  const warnings: string[] = []
  let seq = 0
  for (const [i, item] of items.entries()) {
    for (const variant of values) {
      seq += 1
      const name = lines ? `line-${String(i + 1).padStart(String(items.length).length, '0')}` : typeof item === 'number' ? `seed-${item}` : stripExt(itemBase(item))
      const base = safe(
        fill(pattern, {
          name: safe(name), variant: variant === null ? '' : safe(stripExt(String(variant))), pipeline: pipeline.id,
          seq: String(seq), date: dateStamp(now), time: timeStamp(now), run,
        }),
      )
      if (!base) throw new NamingError('pattern', 'Шаблон: имя получилось пустым. Добавь хотя бы {name}.')
      let n = 1
      let file = `${base}.${ext}`
      const plain = dir ? `${dir}/${file}` : file
      // onTaken = skip: занятое на диске не обходим суффиксом — шаг пропустится (как у сервера).
      if (req.save?.onTaken === 'skip' && onDisk.has(plain) && !inRun.has(plain)) {
        warnings.push(`имя «${file}» уже есть на диске: шаг будет пропущен`)
        inRun.add(plain)
        files.push({ item, variant, path: plain, skip: true })
        continue
      }
      while (used.has(dir ? `${dir}/${file}` : file)) { n += 1; file = `${base}-${n}.${ext}` }
      const path = dir ? `${dir}/${file}` : file
      if (n > 1) warnings.push(`имя занято, будет ${file}`)
      used.add(path); inRun.add(path)
      files.push({ item, variant, path })
    }
  }
  return { files, warnings }
}
