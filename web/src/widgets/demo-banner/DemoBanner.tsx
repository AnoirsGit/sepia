import { apiMode, isDemo, stages } from '@/shared/api'

// Что на подделке, по-человечески: имена методов API читателю ничего не говорят.
const MOCKED: Record<string, string> = {
  cancelRun: 'кнопка «Стоп»', approveRun: 'согласие на цену', subscribe: 'живой поток событий (страница прогона опрашивает сервер)',
  createRun: 'постановка прогонов', listRuns: 'очередь', getRun: 'страница прогона', resultsFor: 'результаты по файлу',
  listPipelines: 'список пайплайнов', quote: 'оценка', upload: 'загрузка', gpu: 'состояние карты',
}

/** Тонкая полоса, пока хоть что-то на странице идёт с подделки (docs/ui.md). */
export function DemoBanner() {
  if (!isDemo) return null
  const mocked = Object.entries(stages).filter(([, v]) => !v.live).map(([k]) => MOCKED[k] ?? k)
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 border-b border-line bg-head px-4 py-1.5 text-center text-[12px] text-mute" role="status">
      <span className="text-ink">Демо-данные:</span>
      {apiMode === 'mock' ? 'всё на подделке, настоящий сервер не зовётся' : `настоящий сервер, но на подделке пока: ${mocked.join(', ')}`}
    </div>
  )
}
