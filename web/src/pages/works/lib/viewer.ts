import type { Pipeline, RunDetail } from '@contract'
import { buildRows, type Row } from '@/entities/run/lib/rows'
import type { Work } from '@/entities/run/lib/works'
import { rowsToLightbox } from '@/features/lightbox/lib/fromRows'
import type { LbPos } from '@/features/lightbox/lib/nav'
import { lbKey, type LbFile } from '@/features/lightbox/model/store'

const keyOf = (w: Work) => `${w.runId ?? ''}/${w.row}`

/**
 * Просмотр для того, что сейчас на странице: каждый исходник один раз и в том же порядке, у него — все варианты его
 * прогона, оригинал первым, как в ленте. Место — номером, а не именем: `cat.png` бывает во многих прогонах сразу.
 * Собираем по нажатию, а не на каждую перерисовку.
 */
export function viewerOf(at: Work, shown: Work[], details: RunDetail[], pipelines: Pipeline[], originalUrl: (name: string) => string): { files: LbFile[]; pos: LbPos } {
  const rows = new Map<string, Row[]>()
  const files = new Map<string, LbFile>()
  for (const w of shown) {
    const key = keyOf(w)
    if (files.has(key) || (w.kind !== 'image' && w.kind !== 'video')) continue
    if (!w.runId) {
      // Файл самого ComfyUI: только смотреть — ни оригинала, ни отметки у него нет.
      files.set(key, { name: w.row, title: w.title, candidates: [{ id: w.id, thumb: w.thumb, label: w.how || 'ComfyUI', url: w.url, kind: w.kind, path: w.path, media: w.width && w.height ? { width: w.width, height: w.height, bytes: null } : null, star: null }] })
      continue
    }
    if (!rows.has(w.runId)) {
      const d = details.find((x) => x.run.id === w.runId)
      rows.set(w.runId, d ? buildRows(d, pipelines.find((p) => p.id === d.run.pipelineId), originalUrl) : [])
    }
    const [file] = rowsToLightbox(rows.get(w.runId)!.filter((r) => r.name === w.row))
    if (file) files.set(key, file)
  }
  const file = Math.max(0, [...files.keys()].indexOf(keyOf(at)))
  const list = [...files.values()]
  return { files: list, pos: { file, cand: Math.max(0, list[file]?.candidates.findIndex((c) => lbKey(c) === at.id) ?? 0) } }
}
