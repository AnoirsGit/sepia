import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import type { Run, Step } from '@contract'
import { api, errorText, originalUrl } from '@/shared/api'
import { usePipelines } from '@/entities/pipeline/model/store'
import { buildFileResults, defaultSides, sidesFrom } from '@/features/compare/lib/files'
import { loadStars, saveStars, toggleStar, type Stars } from '@/features/compare/lib/stars'
import { openAt } from '@/features/lightbox/model/store'
import { CompareViewer } from '@/features/compare/ui/CompareViewer'
import { BackLink } from '@/widgets/run-view/BackLink'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel } from '@/shared/ui/Panel'

/** Сравнение по файлу: все результаты одного исходника — из любых прогонов и пайплайнов — как варианты. */
export function FileComparePage() {
  const name = useParams().name ?? '' // роутер уже раскодировал: второй раз нельзя, «100%.png» на этом падало
  const [query] = useSearchParams()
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
  const sides = file ? (picked ?? sidesFrom(file, query.get('a'), query.get('b')) ?? defaultSides(file)) : null
  const onStar = useCallback((variant: string) => setStars((s) => { const n = toggleStar(s, name, variant); saveStars(starKey, n); return n }), [name, starKey])

  return (
    <>
    <BackLink to="/works" label="Работы" />
    <Page size="full" title={file?.title ?? name} note="Всё, что получалось из этого файла, — в любые дни и любыми моделями.">
      {error ? <Notice tone="error">{error}</Notice>
        : !results ? <p className="text-mute">Ищу результаты…</p>
        : !file || !sides ? <Panel className="p-6 text-mute">Из этого файла ещё ничего не готово. Результаты появятся здесь, когда закончится хоть один прогон с ним.</Panel>
        : (
          <CompareViewer
            candidates={file.candidates} aId={sides.a} bId={sides.b} fileKey={`file/${name}`}
            onPick={(side, id) => setPicked({ ...sides, [side]: id })} starred={stars[name] ?? null} onStar={onStar}
            onFull={() => openAt([file], file.name, sides.b)}
          />
        )}
    </Page>
    </>
  )
}
