import { useEffect, useState } from 'react'
import { aheadOf } from '@/entities/executor/lib/queue'
import { useQueue } from '@/entities/executor/model/useQueue'
import { useRuns } from '@/entities/run/model/store'
import { useCovers } from '@/entities/task/model/covers'
import { useJobStore } from '@/features/composer/model/store'
import { useJob } from '@/features/composer/model/useJob'
import { JobPanel } from '@/features/composer/ui/JobPanel'
import { Feed } from '@/widgets/run-gallery/Feed'
import { Welcome } from './Welcome'

const hasFiles = (t: DataTransfer | null) => !!t && [...t.types].includes('Files')

/** Главный экран: слева задание, справа то, что из него вышло. Файл можно бросить в любое место страницы. */
export function CreatePage() {
  const { refresh, feed, loaded } = useRuns()
  const covers = useCovers()
  const job = useJob(() => {
    void refresh()
    // На телефоне результаты ниже панели: показываем, что задание встало. На компьютере они и так перед глазами.
    if (window.matchMedia('(max-width: 1023px)').matches) document.getElementById('results')?.scrollIntoView({ behavior: 'smooth' })
    else window.scrollTo({ top: 0, behavior: 'smooth' })
  })
  const [over, setOver] = useState(false)
  const { take } = job
  // Снимок экрана из буфера — самый короткий путь: Ctrl+V. Текст в поле вставляется как обычно.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => { const f = [...(e.clipboardData?.files ?? [])]; if (f.length) { e.preventDefault(); void take(f) } }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [take])
  // Считает та же функция, что нумерует строки «В очереди»: впереди — всегда место задания без единицы.
  const made = useJobStore((s) => s.made)
  const ahead = aheadOf(useQueue(), job.placed ? made.map((m) => m.id) : [])

  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] gap-4 p-3 lg:grid-cols-[var(--job-w)_minmax(0,1fr)]"
      onDragOver={(e) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); setOver(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
      onDrop={(e) => { if (!hasFiles(e.dataTransfer)) return; e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]) }}
    >
      <section aria-label="Задание" className={`card flex flex-col lg:sticky lg:top-16 lg:h-[calc(100dvh-4.75rem)] lg:overflow-hidden ${over ? '!border-accent' : ''}`}>
        <JobPanel job={job} covers={covers} ahead={ahead} />
      </section>
      <section id="results" aria-label="Результаты" className="min-w-0 scroll-mt-16 lg:pr-3">
        {loaded && feed.length === 0 ? <Welcome covers={covers} onTask={job.goTask} tasks={job.tasks} /> : <Feed />}
      </section>
      {over && <div aria-hidden className="pointer-events-none fixed inset-0 z-30 grid place-items-center bg-bg/70"><p className="rounded-2xl border-2 border-dashed border-accent bg-panel px-8 py-6 text-[18px] font-medium">Отпускай — добавлю в задание</p></div>}
    </div>
  )
}
