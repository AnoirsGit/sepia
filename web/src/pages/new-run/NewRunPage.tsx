import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { collapseGroups, sameGroup } from '@/entities/pipeline/lib/groups'
import { PipelineCard } from '@/entities/pipeline/ui/PipelineCard'
import { NewRunForm } from '@/features/new-run/ui/NewRunForm'
import type { Draft } from '@/features/new-run/model/request'
import { Notice } from '@/shared/ui/Panel'

export function NewRunPage() {
  const { pipelines, loaded, error, load } = usePipelines()
  const [params, setParams] = useSearchParams()
  useEffect(() => { void load() }, [load])
  // «Открыть в …» у LoRA другого семейства: черновик переезжает на другой пайплайн (поля, файлы и подсказка остаются).
  const [carry, setCarry] = useState<{ pipelineId: string; draft: Draft } | null>(null)

  // Первым стоит «Апскейл» (docs/ui.md); выбранный пайплайн живёт в адресе — «Запустить с этим» ведёт сюда.
  const ordered = collapseGroups(pipelines).sort((a, b) => Number(b.id === 'upscale') - Number(a.id === 'upscale'))
  const chosen = pipelineById(pipelines, params.get('pipeline') ?? '') ?? ordered[0]

  return (
    <>
      <h1 className="mb-4 text-lg font-semibold">Новый прогон</h1>
      {error && <Notice tone="error">{error}</Notice>}
      {!loaded && <p className="text-mute">Загружаю пайплайны…</p>}
      {chosen && (
        <div className="grid gap-6 md:grid-cols-[17rem_1fr]">
          <div className="flex flex-col gap-2">
            {ordered.map((p) => <PipelineCard key={p.id} p={p} selected={sameGroup(chosen, p)} onSelect={() => setParams({ pipeline: p.id })} />)}
          </div>
          <div className="max-w-xl">
            {/* key: смена пайплайна — новая форма с чистыми полями, а не перетёкшие значения. */}
            <NewRunForm key={chosen.id} pipeline={chosen} initial={carry?.pipelineId === chosen.id ? carry.draft : undefined} onSwitch={(pipelineId, draft) => { setCarry({ pipelineId, draft }); setParams({ pipeline: pipelineId }) }} />
          </div>
        </div>
      )}
    </>
  )
}
