import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Run, Step } from '@contract'
import { api, errorText, originalUrl } from '@/shared/api'
import { usePipelines } from '@/entities/pipeline/model/store'
import { buildFileResults, defaultSides } from '@/features/compare/lib/files'
import { loadStars, saveStars, toggleStar, type Stars } from '@/features/compare/lib/stars'
import { openAt } from '@/features/lightbox/model/store'
import { CompareViewer } from '@/features/compare/ui/CompareViewer'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel } from '@/shared/ui/Panel'

/** Сравнение по файлу: все результаты одного исходника — из любых прогонов и пайплайнов — как варианты. */
export function FileComparePage() {
  const name = decodeURIComponent(useParams().name ?? '')
  const [results, setResults] = useState<Array<{ run: Run; step: Step }> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pipelines = usePipelines((s) => s.pipelines)
  const loadPipelines = usePipelines((s) => s.load)
  // Звёзды хранятся под ключом «file:<имя>»: это не один прогон, а все результаты файла.
  const starKey = `file:${name}`
  const [stars, setStars] = useState<Stars>(() => loadStars(starKey))
  const [picked, setPicked] = useState<{ a: string; b: string } | null>(null)
  useEffect(() => { void loadPipelines() }, [loadPipelines])
  useEffect(() => {
    let dead = false
    setResults(null); setPicked(null); setStars(loadStars(starKey))
    api.resultsFor(name).then((r) => { if (!dead) setResults(r) }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
  }, [name, starKey])

  const file = useMemo(() => (results ? buildFileResults(name, results, pipelines, originalUrl) : null), [results, pipelines, name])
  const sides = file ? (picked ?? defaultSides(file)) : null
  const onStar = useCallback((variant: string) => setStars((s) => { const n = toggleStar(s, name, variant); saveStars(starKey, n); return n }), [name, starKey])

  return (
    <Page size="full" title={`Все результаты · ${file?.title ?? name}`} note="Из любых прогонов и пайплайнов. Подпись варианта — «пайплайн · модель · дата».">
      <p className="mb-3 md:hidden"><Link to="/compare" className="text-[13px] text-mute hover:text-ink">← Сравнение</Link></p>
      {error ? <Notice tone="error">{error}</Notice>
        : !results ? <p className="text-mute">Загружаю…</p>
        : !file || !sides ? <Panel className="p-6 text-mute">У файла «{name}» пока нет готовых результатов.</Panel>
        : (
          <CompareViewer
            candidates={file.candidates} aId={sides.a} bId={sides.b} fileKey={`file/${name}`}
            onPick={(side, id) => setPicked({ ...sides, [side]: id })} starred={stars[name] ?? null} onStar={onStar}
            onFull={() => openAt([file], file.name, sides.b)}
          />
        )}
    </Page>
  )
}
