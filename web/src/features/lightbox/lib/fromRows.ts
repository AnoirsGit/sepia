import type { Row } from '@/entities/run/lib/rows'
import { inputThumb, resultThumb } from '@/shared/api'
import type { LbFile } from '../model/store'

/** Ряды ленты → файлы просмотра: берём только готовые картинки и ролики (заглушкам открывать нечего; звук и текст лента показывает сама). */
export function rowsToLightbox(rows: Row[]): LbFile[] {
  return rows
    .map((r) => ({
      name: r.name, title: r.title,
      candidates: r.tiles.filter((t) => t.state === 'ready' && t.url && (t.kind === 'image' || t.kind === 'video')).map((t) => ({
        id: t.cid, key: t.id, label: t.label, url: t.url!, thumb: t.media ? resultThumb(t.media, 160) : t.kind === 'image' ? inputThumb(r.name, 160) : null, kind: t.kind === 'video' ? 'video' as const : 'image' as const, path: t.path, gpuSeconds: t.gpuSeconds,
        star: t.seq !== null ? { runId: t.runId, seq: t.seq, starred: t.starred } : null,
        media: t.media ? { width: t.media.width, height: t.media.height, bytes: t.media.bytes } : null,
      })),
    }))
    .filter((f) => f.candidates.length > 0)
}
