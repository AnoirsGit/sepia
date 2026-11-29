import { useEffect, useState } from 'react'
import type { NewRun, Quote } from '@contract'
import { api, errorText } from '@/shared/api'

/** Оценка пересчитывается при каждой правке; чтобы не слать запрос на каждую букву — пауза 250 мс. */
export function useQuote(req: NewRun | null) {
  const [quote, setQuote] = useState<Quote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const key = req ? JSON.stringify(req) : ''

  useEffect(() => {
    if (!req) { setQuote(null); setError(null); return }
    let stale = false
    const t = setTimeout(() => {
      api.quote(req).then(
        (q) => { if (!stale) { setQuote(q); setError(null) } },
        (e) => { if (!stale) { setQuote(null); setError(errorText(e)) } },
      )
    }, 250)
    return () => { stale = true; clearTimeout(t) }
    // req приходит новым объектом на каждый рендер — сравниваем по содержимому.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return { quote, error }
}
