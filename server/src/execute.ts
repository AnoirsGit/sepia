// Исполнитель прогона (шаг 1б): шаг за шагом — файл в ComfyUI, граф в очередь, ждать, забрать результат.
//
// Наивно нарочно. Воркер берёт шаги, которые ещё не «готово», и делает их с нуля. Шаг, который умер в
// состоянии «отправлен», будет отправлен снова — и карта посчитает его второй раз. На шаге 2 это лечится
// ключом шага и сверкой, на шаге 3 — продолжением с правильного места. Сейчас — только увидеть.
import { openAsBlob } from 'node:fs'
import { extname, join } from 'node:path'
import { homedir } from 'node:os'
import type pg from 'pg'
import type { Media, NewRun } from '../../shared/types.ts'
import type { Config } from './config.ts'
import type { Catalog, LoadedPipeline, Workflow } from './pipelines.ts'
import { writeStep, type Lease } from './lease.ts'
import { itemOf, type RunInput } from './runs.ts'
import { insertLoras } from './loras.ts'
import { applyNodes } from './nodes.ts'
import { mergeValues } from './effective.ts'
import { openUnique, readablePath, takenIn } from './guard.ts'
import { fsBase, isFsItem, openFsInput } from './fsitems.ts'
import type { Root } from './roots.ts'
import { planOutputs } from './naming.ts'
import { readOriginal } from './uploads.ts'
import { imageSize } from './imagesize.ts'
import { probeVideo } from './probe.ts'
import { ComfyUnreachable, type ComfyClient } from './providers/comfy.ts'

export interface ExecDeps {
  pool: pg.Pool
  config: Config
  catalog: Catalog
  comfy: ComfyClient
  log?: (m: string) => void
}

/**
 * Граф для одного шага: копия графа пайплайна с подставленными значениями.
 * Значения сводит mergeValues: по умолчанию ← параметры ← набор (preset) ← набор шага ← файл, сид и вариант шага.
 * Параметр адресуется заголовком ноды, не номером (docs/architecture.md).
 */
export function buildWorkflow(lp: LoadedPipeline, input: RunInput, values: Record<string, string | number>, outputPrefix: string): Workflow {
  const wf: Workflow = structuredClone(lp.workflow)
  const byTitle = new Map<string, Workflow[string]>()
  for (const node of Object.values(wf)) if (node._meta?.title) byTitle.set(node._meta.title, node)
  const effective = mergeValues(lp.pipeline, input.params, values)
  for (const p of lp.pipeline.params) {
    const v = effective[p.name]
    if (v === undefined) continue
    const node = byTitle.get(p.node)! // узел есть: это проверено при загрузке пайплайна
    // Списки выбора отдают строки, а граф ждёт число там, где в нём стояло число (сила LoRA, мегапиксели).
    node.inputs[p.input] = typeof node.inputs[p.input] === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v
  }
  byTitle.get(lp.pipeline.output.node)!.inputs[lp.pipeline.output.input] = outputPrefix
  // Свои LoRA — цепочкой после ноды из описания пайплайна (проверено при загрузке и в запросе).
  if (lp.pipeline.lora && input.loras?.length) insertLoras(wf, lp.pipeline.lora.after, input.loras)
  // Правки литералов — последними: они перекрывают всё, кроме входов, которые уже задают параметры (их запрос не пропускает).
  applyNodes(wf, input.nodes)
  return wf
}

export async function executeRun(d: ExecDeps, lease: Lease, alive: () => boolean): Promise<void> {
  const log = d.log ?? (() => {})
  const { rows } = await d.pool.query<{ input: RunInput }>('SELECT input FROM runs WHERE id = $1', [lease.runId])
  const input = rows[0]!.input
  const lp = d.catalog.items.get(input.pipeline)
  if (!lp) throw new Error(`нет пайплайна «${input.pipeline}»`)

  // Куда класть результаты. План считается заново при каждом взятии прогона: файлы, которые положил прошлый
  // воркер, теперь «заняты» — и повтор получит имя с -2. Это тоже часть наивности шага 1б.
  // Корень записи: из save.root, по умолчанию outputs. Писать можно только в rw (запрос это уже проверил; здесь — на случай,
  // что roots.json поменяли между постановкой и шагом).
  const rootId = input.save?.root ?? 'outputs'
  const root = d.config.roots.find((r) => r.id === rootId)
  if (!root) throw new Error(`корня «${rootId}» больше нет в roots.json`)
  if (root.mode !== 'rw') throw new Error(`корень «${rootId}» только для чтения: туда не пишем`)
  const originals = new Map<string, string>()
  for (const it of input.items) if (typeof it === 'string') originals.set(it, isFsItem(it) ? fsBase(it) : (await readOriginal(d.config.dataDir, it)) ?? it)
  const req: NewRun = { pipelineId: input.pipeline, params: input.params, items: input.items, ...(input.vary ? { vary: input.vary } : {}), ...(input.save ? { save: input.save } : {}) }
  const plan = planOutputs({
    pipeline: lp.pipeline, req, runId: lease.runId, now: new Date(), root: '',
    originalOf: (n) => originals.get(n),
    taken: (p) => takenIn(root.path, p),
  })

  const steps = await d.pool.query<{ seq: number; status: string }>('SELECT seq, status FROM steps WHERE run_id = $1 ORDER BY seq', [lease.runId])
  let failed = 0
  for (const s of steps.rows) {
    if (s.status === 'succeeded' || s.status === 'skipped') continue // готовое не трогаем; всё остальное — с нуля (наивно)
    if (!alive()) return
    const { item, variant } = itemOf(input, s.seq)
    try {
      const planned = plan.files[s.seq - 1]!
      if (planned.skip) {
        // save.onTaken = skip: имя занято на диске — не тратим карту, говорим об этом словами.
        const reason = `имя «${planned.path.split('/').pop()}» уже занято, а в запросе save.onTaken = skip`
        await writeStep(d.pool, lease, s.seq, { status: 'skipped', error: reason }, { type: 'step.skipped', payload: { reason } })
        continue
      }
      await doStep(d, lp, input, lease, root, s.seq, item, variant, planned.path, alive)
    } catch (e) {
      // Связи нет — это не провал шага: шаг остаётся как был, прогон отпускает воркер (worker.ts → release).
      if (e instanceof ComfyUnreachable) throw e
      failed++
      const msg = e instanceof Error ? e.message : String(e)
      log(`шаг ${s.seq} упал: ${msg}`)
      if (!alive()) return
      await writeStep(d.pool, lease, s.seq, { status: 'failed', error: msg }, { type: 'step.failed', payload: { error: msg } })
    }
  }
  if (failed) throw new Error(`упало шагов: ${failed} из ${steps.rows.length}`)
}

async function doStep(
  d: ExecDeps, lp: LoadedPipeline, input: RunInput, lease: Lease, root: Root, seq: number,
  item: string | number | null, variant: string | number | null, outPath: string, alive: () => boolean,
) {
  const p = lp.pipeline
  const values: Record<string, string | number> = {}
  if (input.vary && variant !== null) values[input.vary.param] = variant

  // Файлы — и файл шага, и картинки-параметры (у «Товара в сцене») — сначала кладём в ComfyUI.
  const fileParams = p.params.filter((x) => x.type === 'image' || x.type === 'video')
  for (const fp of fileParams) {
    const ours = fp.name === p.each?.param ? item : input.params[fp.name]
    if (typeof ours !== 'string') continue
    // Файл с этого ПК (fs:) — сверяем с тем, что видели при постановке, и отдаём потоком; загрузка — тоже потоком с диска.
    const source = isFsItem(ours)
      ? (await openFsInput(d.config.roots, ours, input.fsMeta?.[ours])).blob
      : await openAsBlob(await readablePath(join(d.config.dataDir, 'uploads'), ours))
    // Имя во входе ComfyUI — из номера прогона и шага: повтор шага перезапишет тот же файл, а не наплодит новых.
    values[fp.name] = await d.comfy.upload(source, `${lease.runId}-${seq}-${fp.name}${extname(ours)}`)
  }
  if (p.each && typeof item === 'number') values[p.each.param] = item // сиды

  const wf = buildWorkflow(lp, input, values, `sepia/${lease.runId}/${seq}`)
  const promptId = await d.comfy.submit(wf) // ← наивно: новая задача при каждом вызове
  if (!(await writeStep(d.pool, lease, seq, { status: 'submitted', providerJobId: promptId }, { type: 'step.submitted', payload: { promptId } }))) return

  const done = await d.comfy.wait(promptId, alive)
  const file = done.files[0]
  if (!file) throw new Error('ComfyUI закончил, но файла результата нет')
  const bytes = await d.comfy.download(file)
  // Через guard: wx — готовое не затирается (имя заняли между планом и записью — станет -2), симлинк наружу не пройдёт.
  const created = await openUnique(root.path, outPath)
  try {
    await created.handle.writeFile(bytes)
  } finally {
    await created.handle.close()
  }
  const abs = created.real
  outPath = created.rel

  const media = await mediaOf(p.kind, abs, bytes)
  const url = root.id === 'outputs'
    ? `/api/files/outputs/${outPath.split('/').map(encodeURIComponent).join('/')}`
    : `/api/fs/file?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(outPath)}`
  const result = { url, path: outPath, ...(root.id === 'outputs' ? {} : { root: root.id }), gpuSeconds: Math.round(done.gpuSeconds * 10) / 10, ...media }
  await writeStep(d.pool, lease, seq, { status: 'succeeded', result }, { type: 'step.succeeded', payload: { gpuSeconds: result.gpuSeconds, path: outPath.replace(homedir(), '~') } }, done.gpuSeconds)
}

async function mediaOf(kind: string, abs: string, bytes: Uint8Array): Promise<Media> {
  if (kind === 'video') {
    const v = await probeVideo(abs)
    return { kind: 'video', width: v.width, height: v.height, seconds: v.seconds, bytes: bytes.length }
  }
  const s = imageSize(bytes)
  return { kind: 'image', width: s?.width ?? null, height: s?.height ?? null, seconds: null, bytes: bytes.length }
}
