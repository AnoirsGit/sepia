import type { Pipeline, RunDetail } from '@contract'
import { originalUrl } from '@/shared/api'
import { buildRows } from '@/entities/run/lib/rows'
import { rowsToLightbox } from '@/features/lightbox/lib/fromRows'
import { openAt } from '@/features/lightbox/model/store'
import { Preview, rowAspect, type PreviewSize } from './Preview'

/** Ряды превью прогона: по ряду на файл, оригинал первым. Клик по картинке открывает просмотр всего прогона. */
export function RunRows({ detail, pipeline, size, maxRows }: { detail: RunDetail; pipeline: Pipeline | undefined; size: PreviewSize; maxRows?: number }) {
  const rows = buildRows(detail, pipeline, originalUrl)
  const shown = maxRows ? rows.slice(0, maxRows) : rows
  const files = rowsToLightbox(rows)
  return (
    <div className="flex flex-col gap-3">
      {shown.map((row) => {
        const aspect = rowAspect(row.tiles)
        return (
          <div key={row.name}>
            {rows.length > 1 && <div className="mb-1 truncate text-[12px] text-mute">{row.title}</div>}
            <div className={size === 'page' ? 'flex flex-wrap gap-3 pb-2' : 'flex gap-2 overflow-x-auto pb-2'}>
              {row.tiles.map((t) => <Preview key={t.id} tile={t} aspect={aspect} size={size} onOpen={() => openAt(files, row.name, t.cid)} />)}
            </div>
          </div>
        )
      })}
      {maxRows && rows.length > maxRows && <div className="text-[12px] text-mute">… и ещё {rows.length - maxRows} {rows.length - maxRows === 1 ? 'файл' : 'файлов'} — на странице прогона</div>}
    </div>
  )
}
