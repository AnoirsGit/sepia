import { useState } from 'react'
import type { Pipeline, RunDetail } from '@contract'
import { originalUrl } from '@/shared/api'
import { buildRows, onlyStarred } from '@/entities/run/lib/rows'
import { toggleStar } from '@/entities/run/model/store'
import { rowsToLightbox } from '@/features/lightbox/lib/fromRows'
import { openAt } from '@/features/lightbox/model/store'
import { countWord } from '@/shared/lib/format'
import { tableLayout } from '@/entities/run/lib/table'
import { ResultTable } from './ResultTable'
import { Preview, rowAspect, type PreviewSize } from './Preview'

/**
 * Ряды превью прогона: по ряду на файл, оригинал первым. Показываем ВСЕ файлы: длинный прогон после `collapseAfter`
 * рядов сворачивается в «показать ещё N» на месте. Клик по картинке открывает просмотр всего прогона.
 */
export function RunRows({ detail, pipeline, size, collapseAfter, starredOnly }: { detail: RunDetail; pipeline: Pipeline | undefined; size: PreviewSize; collapseAfter?: number; starredOnly?: boolean }) {
  const [open, setOpen] = useState(false)
  const all = buildRows(detail, pipeline, originalUrl)
  const rows = starredOnly ? onlyStarred(all) : all
  const files = rowsToLightbox(rows)
  const limit = collapseAfter && !open ? collapseAfter : rows.length
  const shown = rows.slice(0, limit)
  const hidden = rows.length - shown.length
  const table = tableLayout(rows)
  return (
    <div className="flex flex-col gap-3">
      {table && <ResultTable layout={table} limit={limit} onOpen={(file, cid) => openAt(files, file, cid)} onStar={(t) => void toggleStar(t.runId, t.seq!)} />}
      {!table && shown.map((row) => {
        const aspect = rowAspect(row.tiles)
        return (
          <div key={row.name}>
            {rows.length > 1 && <div className="mb-1 truncate text-[12px] text-mute">{row.title}</div>}
            <div className={size === 'page' ? 'flex flex-wrap gap-3 pb-2' : 'flex gap-2 overflow-x-auto pb-2'}>
              {row.tiles.map((t) => <Preview key={t.id} tile={t} aspect={aspect} size={size} count={row.tiles.length} onOpen={() => openAt(files, row.name, t.cid)} onStar={t.seq !== null ? () => void toggleStar(t.runId, t.seq!) : undefined} />)}
            </div>
          </div>
        )
      })}
      {hidden > 0 && (
        <button type="button" onClick={() => setOpen(true)} className="self-start cursor-pointer rounded-md border border-line px-3 py-1.5 text-[13px] hover:bg-raise">
          показать ещё {countWord(hidden, 'файл', 'файла', 'файлов')}
        </button>
      )}
      {open && collapseAfter && rows.length > collapseAfter && (
        <button type="button" onClick={() => setOpen(false)} className="self-start cursor-pointer text-[12px] text-mute underline hover:text-ink">свернуть</button>
      )}
    </div>
  )
}
