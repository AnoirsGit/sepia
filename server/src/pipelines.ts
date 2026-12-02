// Каталог пайплайнов: читаем pipelines/<id>/pipeline.json и сверяем с графом workflow.api.json.
// Сломанный пайплайн не роняет сервер: он попадает в `problems`, остальные работают.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Pipeline } from '../../shared/types.ts'
import { checkValue } from './quote.ts'

const paramSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['text', 'image', 'video', 'int', 'seed', 'select', 'model', 'lora']),
  kind: z.enum(['diffusion', 'text_encoder', 'vae', 'upscale', 'seedvr2']).optional(),
  family: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  label: z.string(),
  node: z.string().min(1),
  input: z.string().min(1),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.string()).optional(),
  compare: z.boolean().optional(),
  hint: z.string().optional(),
})

const presetSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  hint: z.string().optional(),
  values: z.record(z.string(), z.union([z.string(), z.number()])),
})

export const pipelineSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  kind: z.enum(['image', 'video', 'tool']),
  group: z.object({ id: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().optional(), order: z.number().int().optional() }).optional(),
  variant: z.string().min(1).max(40).optional(),
  params: z.array(paramSchema),
  each: z.object({ param: z.string(), max: z.number().int().positive() }).optional(),
  presets: z.array(presetSchema).optional(),
  lora: z.object({ family: z.string().regex(/^[a-z0-9_-]{1,40}$/), after: z.string().min(1) }).optional(),
  output: z.object({ node: z.string().min(1), input: z.string().min(1) }),
  vramGb: z.number(),
  estSeconds: z.number(),
  models: z.array(z.string()),
})

/** Граф ComfyUI в API-формате: номер ноды → нода. */
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

export interface LoadedPipeline {
  pipeline: Pipeline
  workflow: Workflow
}

export interface Catalog {
  items: Map<string, LoadedPipeline>
  problems: string[] // по-русски, по одной строке на сломанный пайплайн
}

/** Ошибки сверки описания с графом; пусто — всё сходится. */
export function checkAgainstWorkflow(p: Pipeline, wf: Workflow): string[] {
  const errors: string[] = []
  const titles = new Map<string, Workflow[string]>()
  for (const node of Object.values(wf)) if (node._meta?.title) titles.set(node._meta.title, node)
  for (const param of p.params) {
    const node = titles.get(param.node)
    if (!node) errors.push(`параметр «${param.name}»: в графе нет ноды с заголовком «${param.node}»`)
    else if (!(param.input in node.inputs)) errors.push(`параметр «${param.name}»: у ноды «${param.node}» нет входа «${param.input}»`)
  }
  const out = titles.get(p.output.node)
  if (!out) errors.push(`output: в графе нет ноды с заголовком «${p.output.node}»`)
  else if (!(p.output.input in out.inputs)) errors.push(`output: у ноды «${p.output.node}» нет входа «${p.output.input}»`)
  if (p.lora && !titles.has(p.lora.after)) errors.push(`lora: в графе нет ноды «${p.lora.after}», после которой встраивать`)
  // Наборы: id не повторяются, ключи — настоящие параметры, значения годны для этих параметров.
  const seen = new Set<string>()
  for (const preset of p.presets ?? []) {
    if (seen.has(preset.id)) errors.push(`набор «${preset.id}» объявлен дважды`)
    seen.add(preset.id)
    for (const [key, value] of Object.entries(preset.values)) {
      const spec = p.params.find((x) => x.name === key)
      if (!spec) errors.push(`набор «${preset.id}»: параметра «${key}» нет в пайплайне`)
      else if (spec.type === 'image' || spec.type === 'video') errors.push(`набор «${preset.id}»: файловый параметр «${key}» набором не задаётся`)
      else {
        const err = checkValue(spec, value, `набор «${preset.id}», «${key}»`)
        if (err) errors.push(err)
      }
    }
  }
  if (p.group && !p.variant) errors.push('group: у пайплайна из группы нужна подпись варианта (variant)')
  if (p.variant && !p.group) errors.push('variant: подпись варианта без группы (group)')
  if (p.each && !p.params.some((x) => x.name === p.each!.param)) {
    errors.push(`each: параметра «${p.each.param}» нет в списке параметров`)
  }
  return errors
}

async function loadDir(dir: string, optional: boolean): Promise<Catalog> {
  const catalog: Catalog = { items: new Map(), problems: [] }
  let names: string[]
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {
    if (!optional) catalog.problems.push(`папка пайплайнов не читается: ${dir}`)
    return catalog
  }
  for (const name of names) {
    try {
      const raw = JSON.parse(await readFile(join(dir, name, 'pipeline.json'), 'utf8'))
      const parsed = pipelineSchema.safeParse(raw)
      if (!parsed.success) {
        const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'корень'}: ${i.message}`).join('; ')
        throw new Error(`описание не подходит под тип Pipeline (${why})`)
      }
      const pipeline: Pipeline = parsed.data
      if (pipeline.id !== name) throw new Error(`id «${pipeline.id}» не совпадает с именем папки`)
      const workflow = JSON.parse(await readFile(join(dir, name, 'workflow.api.json'), 'utf8')) as Workflow
      const errors = checkAgainstWorkflow(pipeline, workflow)
      if (errors.length) throw new Error(errors.join('; '))
      catalog.items.set(name, { pipeline, workflow })
    } catch (e) {
      catalog.problems.push(`пайплайн «${name}» пропущен: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return catalog
}

/**
 * Каталог из двух источников: `dir` — встроенные (репозиторий), `mineDir` — свои, импортированные (вне git,
 * решение 8 дизайна 02.12). Нет папки своих — не ошибка. При совпадении id побеждает свой, если он целый;
 * сломанный свой не прячет встроенный.
 */
export async function loadPipelines(dir: string, mineDir?: string): Promise<Catalog> {
  const catalog = await loadDir(dir, false)
  if (!mineDir) return catalog
  const mine = await loadDir(mineDir, true)
  for (const [id, item] of mine.items) catalog.items.set(id, item)
  catalog.problems.push(...mine.problems)
  return catalog
}
