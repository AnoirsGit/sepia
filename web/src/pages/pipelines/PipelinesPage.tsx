import { useEffect, useMemo } from 'react'
import { Link } from 'react-router'
import { usePipelines } from '@/entities/pipeline/model/store'
import { PipelineCard } from '@/entities/pipeline/ui/PipelineCard'
import { useTasks } from '@/entities/task/model/store'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { rememberPick } from '@/features/task-pick/model/pick'
import { Page } from '@/shared/ui/Page'
import { Notice, SectionTitle } from '@/shared/ui/Panel'
import { cardsBySection, perRun } from './lib/cards'

/** Каталог: что sepia умеет, готово ли это к работе и как начать. Выбирают модель на главном экране, здесь — смотрят. */
export function PipelinesPage() {
  const { pipelines, loaded, error, load } = usePipelines()
  const { tasks, loaded: tasksLoaded, error: tasksError, load: loadTasks } = useTasks()
  useEffect(() => { void load(); void loadTasks() }, [load, loadTasks])
  const sections = useMemo(() => cardsBySection(pipelines, tasks), [pipelines, tasks])
  return (
    <Page title="Пайплайны" note="Готовые рецепты для видеокарты: что умеет каждый, сколько занимает и всё ли для него на месте.">
      {(error ?? tasksError) && <Notice tone="error">{error ?? tasksError}</Notice>}
      {!error && !tasksError && (!loaded || !tasksLoaded) && <p className="text-mute">Загружаю…</p>}
      {loaded && !error && pipelines.length === 0 && <Notice>Пайплайнов нет. Каждый — папка в «pipelines» рядом с сервером: добавь её и перезапусти сервер.</Notice>}
      {tasksLoaded && sections.map((s) => (
        <section key={s.id} className="mt-8 first:mt-0">
          <SectionTitle>{s.label}</SectionTitle>
          {/* Карточки в ряду одной высоты; раскрыли подробности — соседние не тянутся за ней пустотой. */}
          <ul className="grid gap-3 has-[details[open]]:items-start md:grid-cols-2 xl:grid-cols-3">
            {s.cards.map((c) => (
              <li key={c.p.id} className="grid">
                <PipelineCard p={c.p} icon={<TaskIcon id={c.pick ? tasks.find((t) => t.id === c.pick!.task)!.id : 'other'} />} phrase={c.phrase} facts={perRun(c.p)} models={c.models}
                  // Галочку («Доводить лица») адрес не несёт — кладём выбор в память задачи, оттуда его возьмёт главный экран.
                  action={<Link to={c.to} onClick={() => { if (c.pick) rememberPick(c.pick) }} aria-label={`Создать: ${c.p.title}`} className="btn">Создать</Link>}>
                  {c.where && <dt>Где выбрать в «Создать»</dt>}
                  {c.where && <dd>{c.where}</dd>}
                  <dt>Все поля сразу</dt>
                  <dd><Link to={`/new?pipeline=${c.p.id}`} className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">Подробная форма</Link></dd>
                </PipelineCard>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Page>
  )
}
