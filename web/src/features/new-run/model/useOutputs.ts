import { useEffect, useState } from 'react'
import type { NewRun, OutputPlan } from '@contract'
import { api, errorText } from '@/shared/api'

/** Папки, которые уже есть в корне результатов: список берём один раз за сессию страницы. */
let dirsPromise: Promise<{ root: string; dirs: string[] }> | null = null
export function useOutputDirs() {
  const [data, setData] = useState<{ root: string; dirs: string[] } | null>(null)
  useEffect(() => {
    dirsPromise ??= api.listOutputDirs()
    let dead = false
    dirsPromise.then((d) => { if (!dead) setData(d) }, () => { dirsPromise = null }) // нет списка — вписывают руками
    return () => { dead = true }
  }, [])
  return data
}

/** «Получится»: какие файлы лягут и что с именами. Пересчитывается при каждой правке, с паузой 300 мс. */
export function usePlan(req: NewRun | null) {
  const [plan, setPlan] = useState<OutputPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const key = req ? JSON.stringify(req) : ''
  useEffect(() => {
    if (!req) { setPlan(null); setError(null); return }
    let stale = false
    const t = setTimeout(() => {
      api.planOutputs(req).then(
        (p) => { if (!stale) { setPlan(p); setError(null) } },
        (e) => { if (!stale) { setPlan(null); setError(errorText(e)) } },
      )
    }, 300)
    return () => { stale = true; clearTimeout(t) }
    // req приходит новым объектом на каждый рендер — сравниваем по содержимому.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { plan, error }
}
