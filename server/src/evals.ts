// Ожидания приёмки пайплайна (шаг 13ж): pipelines/<id>/evals.json. Пока один вид — «какое движение камеры должно
// получиться на каждый вариант параметра камеры»; мерит его ops/camera-check.py (шаг 13д). Файл не обязателен.
// Сломанный файл делает пайплайн проблемой, как сломанный pipeline.json: ожидание, которое тихо не проверяется, хуже,
// чем никакого.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Pipeline } from '../../shared/types.ts'

/**
 * Классы движения камеры — закрытый список, тот же, что печатает ops/camera-check.py. Знак как там: «камера едет
 * вправо» = содержимое кадра уходит влево; наезд — масштаб растёт.
 */
export const CAMERA_CLASSES = ['static', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'zoom-in', 'zoom-out', 'roll', 'orbit', 'handheld'] as const
export type CameraClass = (typeof CAMERA_CLASSES)[number]

const cls = z.enum(CAMERA_CLASSES)

// Строгие объекты: опечатка в ключе («alsoOK») — ошибка описания, а не ожидание, которое тихо не работает.
const cameraCase = z.strictObject({
  expect: cls, // что должно получиться — это и передаётся в camera-check --expect
  alsoOk: z.array(cls).min(1).optional(), // что тоже годится: где метод не различает классы (облёт плоской сцены = панорама)
  frozenOk: z.boolean().optional(), // признак «клип заморожен» для этого варианта не брак (неподвижная камера)
  note: z.string().optional(), // почему так — человеку
})

export const evalsSchema = z.strictObject({
  camera: z.strictObject({
    param: z.string().min(1), // параметр-select пайплайна, по варианту которого выбирается ожидание
    tool: z.string().min(1), // чем мерить, путь от корня репозитория
    firstFrame: z.boolean(), // сверять ли кадр 0 со входной картинкой (у «картинка → видео» — да)
    cases: z.record(z.string(), cameraCase),
  }).optional(),
})

export type Evals = z.infer<typeof evalsSchema>
export type CameraCase = z.infer<typeof cameraCase>

/** Ошибки сверки ожиданий с пайплайном; пусто — сходится. На каждый вариант камеры — ровно одно ожидание. */
export function checkEvals(p: Pipeline, e: Evals): string[] {
  const cam = e.camera
  if (!cam) return []
  const spec = p.params.find((x) => x.name === cam.param)
  if (!spec || spec.type !== 'select') return [`evals.json: параметр «${cam.param}» — не select этого пайплайна`]
  const options = spec.options ?? []
  const errors: string[] = []
  for (const o of options) if (!cam.cases[o]) errors.push(`evals.json: нет ожидания для «${o}»`)
  for (const k of Object.keys(cam.cases)) if (!options.includes(k)) errors.push(`evals.json: «${k}» нет среди вариантов «${cam.param}»`)
  for (const [k, c] of Object.entries(cam.cases)) if (c.alsoOk?.includes(c.expect)) errors.push(`evals.json: у «${k}» класс «${c.expect}» и в expect, и в alsoOk`)
  return errors
}

/** evals.json из папки пайплайна: нет файла — undefined; не JSON или не по схеме — ошибка с причиной. */
export async function loadEvals(dir: string): Promise<Evals | undefined> {
  let text: string
  try {
    text = await readFile(join(dir, 'evals.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`evals.json не читается как JSON (${e instanceof Error ? e.message : String(e)})`)
  }
  const parsed = evalsSchema.safeParse(raw)
  if (!parsed.success) throw new Error(`evals.json не по схеме (${parsed.error.issues.map((i) => `${i.path.join('.') || 'корень'}: ${i.message}`).join('; ')})`)
  return parsed.data
}
