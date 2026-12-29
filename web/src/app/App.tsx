import { useCallback, useEffect } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router'
import { feedInterval, useRuns } from '@/entities/run/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useExecutor } from '@/entities/executor/model/store'
import { useTasks } from '@/entities/task/model/store'
import { AppShell } from './AppShell'
import { Page } from '@/shared/ui/Page'
import { MapPage } from '@/pages/map/MapPage'
import { JournalPage } from '@/pages/journal/JournalPage'
import { NewRunPage } from '@/pages/new-run/NewRunPage'
import { PipelinesPage } from '@/pages/pipelines/PipelinesPage'
import { CreatePage } from '@/pages/create/CreatePage'
import { WorksPage } from '@/pages/works/WorksPage'
import { ComparePage } from '@/pages/compare/ComparePage'
import { FileComparePage } from '@/pages/compare/FileComparePage'
import { RunComparePage } from '@/pages/run-compare/RunComparePage'
import { RunDetailPage } from '@/pages/run-detail/RunDetailPage'

function Layout() {
  const refresh = useRuns((s) => s.refresh)
  const loadPipelines = usePipelines((s) => s.load)
  const loadTasks = useTasks((s) => s.load)
  // Один опрос на всё приложение: карта и очередь читают одно и то же состояние.
  // Частота зависит от того, идёт ли что-то: раз в 2 с при работе, раз в 15 с в покое. Смена частоты пересоздаёт таймер,
  // поэтому только что поставленный прогон тут же переводит ленту на быстрый опрос.
  const interval = useRuns((s) => feedInterval(s.runs))
  // Пайплайны и задачи читаются один раз. Но если сервер в ту минуту не ответил, просим их вместе с лентой, пока не придут:
  // иначе экран так и остался бы пустым до перезагрузки страницы.
  const pull = useCallback(() => { void refresh(); void loadPipelines(); void loadTasks() }, [refresh, loadPipelines, loadTasks])
  useEffect(pull, [pull])
  useEffect(() => {
    const t = setInterval(pull, interval)
    return () => clearInterval(t)
  }, [pull, interval])
  // Состояние исполнителя — одна строка из базы: опрашиваем часто (3 с), чтобы «запускается… 0:23» не отставало.
  const refreshExecutor = useExecutor((s) => s.refresh)
  useEffect(() => {
    void refreshExecutor()
    const t = setInterval(() => void refreshExecutor(), 3000)
    return () => clearInterval(t)
  }, [refreshExecutor])
  return <AppShell><Outlet /></AppShell>
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<CreatePage />} />
          <Route path="works" element={<WorksPage />} />
          <Route path="new" element={<NewRunPage />} />
          <Route path="runs/:id" element={<RunDetailPage />} />
          <Route path="compare" element={<ComparePage />} />
          <Route path="compare/file/:name" element={<FileComparePage />} />
          <Route path="runs/:id/compare" element={<RunComparePage />} />
          {/* Прежний адрес «Все действия»: задачи теперь в верхнем меню, каталог — здесь. */}
          <Route path="actions" element={<Navigate to="/pipelines" replace />} />
          <Route path="pipelines" element={<PipelinesPage />} />
          <Route path="map" element={<MapPage />} />
          <Route path="journal" element={<JournalPage />} />
          <Route path="*" element={<Page title="Такой страницы нет"><p className="text-mute">Проверь адрес или найди нужное: Ctrl+K.</p></Page>} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
