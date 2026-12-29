import { IconMinus, IconPlus } from '@/shared/ui/icons'
import { STEP, type Zoom } from '../model/useZoom'

const btn = 'grid h-full cursor-pointer place-items-center rounded-full hover:bg-white/15 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent'

/** Масштаб словами и кнопками — для тех, кто не догадается крутить колесо. Кнопка справа говорит, что будет по нажатию. */
export function ZoomBar({ zoom }: { zoom: Zoom }) {
  if (zoom.percent === null) return null
  return (
    <div role="group" aria-label="Масштаб" className="flex h-[var(--ctl)] items-center rounded-full border border-white/25 bg-black/80 p-0.5 text-[13px] text-white">
      <button type="button" onClick={() => zoom.by(1 / STEP)} disabled={!zoom.close} aria-label="Отдалить" title="Отдалить (−)" className={`${btn} aspect-square`}><IconMinus size={16} /></button>
      <span className="num w-12 text-center">{zoom.percent}%</span>
      <button type="button" onClick={() => zoom.by(STEP)} aria-label="Приблизить" title="Приблизить (+)" className={`${btn} aspect-square`}><IconPlus size={16} /></button>
      {zoom.fitted
        ? <button type="button" onClick={zoom.full} disabled={zoom.percent === 100} title="Точка картинки в точку экрана (1)" className={`${btn} w-20 font-medium`}>100%</button>
        : <button type="button" onClick={zoom.fit} title="Картинка целиком (0)" className={`${btn} w-20 font-medium`}>Вписать</button>}
    </div>
  )
}
