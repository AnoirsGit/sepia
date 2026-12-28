// npm run check:pipelines — сверить графы с живым ComfyUI: ноды и модели на месте.
import { loadConfig } from '../config.ts'
import { checkPipeline } from '../comfy.ts'
import { loadPipelines } from '../pipelines.ts'

/** Печатает по строке на пайплайн; возвращает код выхода (0 — всё на месте). */
export async function run(comfyUrl: string, pipelinesDir: string, out: (s: string) => void = console.log, minePipelinesDir?: string): Promise<number> {
  const catalog = await loadPipelines(pipelinesDir, minePipelinesDir)
  for (const problem of catalog.problems) out(`✗ ${problem}`)
  let bad = catalog.problems.length
  for (const [id, { pipeline, workflow }] of catalog.items) {
    if (pipeline.runner) { out(`– ${id}: команда, графа нет — в ComfyUI сверять нечего`); continue }
    const res = await checkPipeline(comfyUrl, workflow)
    if (!res.reachable) {
      out(`? ${id}: ComfyUI не отвечает`)
      bad++
    } else if (res.ok) out(`✓ ${id}: всё на месте`)
    else {
      out(`✗ ${id}: не хватает — ${res.missing.join(', ')}`)
      bad++
    }
  }
  return bad === 0 ? 0 : 1
}

// Запускаем только как программу, а не при импорте из теста.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const config = loadConfig()
  process.exitCode = await run(config.comfyUrl, config.pipelinesDir, console.log, config.minePipelinesDir)
}
