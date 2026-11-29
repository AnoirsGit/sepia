import { apiMode, isDemo, stages } from '@/shared/api'

/** Тонкая полоса, пока хоть что-то на странице идёт с подделки (docs/ui.md). */
export function DemoBanner() {
  if (!isDemo) return null
  const liveList = Object.entries(stages).filter(([, v]) => v.live).map(([k]) => k)
  return (
    <div className="border-b border-line bg-raise px-4 py-1 text-center text-[12px] text-mute" role="status">
      <strong className="font-semibold uppercase tracking-widest text-accent">демо-данные</strong>
      {' · '}
      {apiMode === 'mock' ? 'всё на подделке, настоящий сервер не зовётся' : `с сервера живое только: ${liveList.join(', ')}; прогоны и очередь — подделка`}
    </div>
  )
}
