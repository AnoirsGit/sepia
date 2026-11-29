import { useEffect } from 'react'
import { BrowserRouter, NavLink, Outlet, Route, Routes } from 'react-router'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { DemoBanner } from '@/widgets/demo-banner/DemoBanner'
import { GpuStrip } from '@/widgets/gpu-strip/GpuStrip'
import { JournalPage } from '@/pages/journal/JournalPage'
import { NewRunPage } from '@/pages/new-run/NewRunPage'
import { PipelinesPage } from '@/pages/pipelines/PipelinesPage'
import { QueuePage } from '@/pages/queue/QueuePage'
import { RunDetailPage } from '@/pages/run-detail/RunDetailPage'

const NAV = [
  { to: '/', label: 'Очередь', end: true },
  { to: '/new', label: 'Новый прогон' },
  { to: '/pipelines', label: 'Пайплайны' },
  { to: '/journal', label: 'Журнал' },
]

function Layout() {
  const refresh = useRuns((s) => s.refresh)
  const loadPipelines = usePipelines((s) => s.load)
  // Один опрос на всё приложение: полоса карты и очередь читают одно и то же состояние.
  useEffect(() => {
    void refresh(); void loadPipelines()
    const t = setInterval(() => void refresh(), 2000)
    return () => clearInterval(t)
  }, [refresh, loadPipelines])

  return (
    <div className="min-h-screen">
      <div className="sticky top-0 z-20">
        <GpuStrip />
        <DemoBanner />
      </div>
      <nav className="border-b border-line" aria-label="Разделы">
        <ul className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3">
          <li className="flex items-center pr-3 font-semibold tracking-wide text-accent">sepia</li>
          {NAV.map((n) => (
            <li key={n.to}>
              <NavLink
                to={n.to} end={n.end}
                className={({ isActive }) => `block whitespace-nowrap border-b-2 px-3 py-2.5 ${isActive ? 'border-accent text-ink' : 'border-transparent text-mute hover:text-ink'}`}
              >
                {n.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main className="mx-auto max-w-6xl px-4 py-5"><Outlet /></main>
    </div>
  )
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<QueuePage />} />
          <Route path="new" element={<NewRunPage />} />
          <Route path="runs/:id" element={<RunDetailPage />} />
          <Route path="pipelines" element={<PipelinesPage />} />
          <Route path="journal" element={<JournalPage />} />
          <Route path="*" element={<p className="text-mute">Такой страницы нет.</p>} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
