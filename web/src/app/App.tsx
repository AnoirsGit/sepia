import { useEffect } from 'react'
import { BrowserRouter, Outlet, Route, Routes } from 'react-router'
import { feedInterval, useRuns } from '@/entities/run/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { AppShell } from './AppShell'
import { JournalPage } from '@/pages/journal/JournalPage'
import { NewRunPage } from '@/pages/new-run/NewRunPage'
import { PipelinesPage } from '@/pages/pipelines/PipelinesPage'
import { QueuePage } from '@/pages/queue/QueuePage'
import { ComparePage } from '@/pages/compare/ComparePage'
import { FileComparePage } from '@/pages/compare/FileComparePage'
import { RunComparePage } from '@/pages/run-compare/RunComparePage'
import { RunDetailPage } from '@/pages/run-detail/RunDetailPage'

function Layout() {
  const refresh = useRuns((s) => s.refresh)
  const loadPipelines = usePipelines((s) => s.load)
  // Один опрос на всё приложение: карта и очередь читают одно и то же состояние.
  useEffect(() => {
    void loadPipelines()
    let dead = false
    let timer: ReturnType<typeof setTimeout>
    const loop = async () => {
      await refresh()
      if (!dead) timer = setTimeout(() => void loop(), feedInterval(useRuns.getState().runs))
    }
    void loop()
    return () => { dead = true; clearTimeout(timer) }
  }, [refresh, loadPipelines])
  return <AppShell><Outlet /></AppShell>
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<QueuePage />} />
          <Route path="new" element={<NewRunPage />} />
          <Route path="runs/:id" element={<RunDetailPage />} />
          <Route path="compare" element={<ComparePage />} />
          <Route path="compare/file/:name" element={<FileComparePage />} />
          <Route path="runs/:id/compare" element={<RunComparePage />} />
          <Route path="pipelines" element={<PipelinesPage />} />
          <Route path="journal" element={<JournalPage />} />
          <Route path="*" element={<p className="text-mute">Такой страницы нет.</p>} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
