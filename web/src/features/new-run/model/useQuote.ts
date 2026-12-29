import { useCallback, useEffect, useState } from 'react'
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

/**
 * Оценки нескольких прогонов разом — для «сравнить модели»: цена показывается суммой, и согласие спрашивается один
 * раз на все. Пока считается — пустой список; одна оценка не прошла — ошибка с её текстом, без частичной суммы.
 */
export function useQuotes(reqs: NewRun[]): { quotes: Quote[]; error: string | null; retry: () => void } {
  // Оценки помнят, к каким запросам они относятся: старая оценка не попадёт в согласие на изменённый запуск.
  const [got, setGot] = useState<{ key: string; quotes: Quote[]; error: string | null }>({ key: '', quotes: [], error: null })
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify(reqs)
  const retry = useCallback(() => { setGot({ key: '', quotes: [], error: null }); setAttempt((n) => n + 1) }, [])

  useEffect(() => {
    if (!reqs.length) return
    let stale = false
    const t = setTimeout(() => {
      Promise.all(reqs.map((r) => api.quote(r))).then(
        (quotes) => { if (!stale) setGot({ key, quotes, error: null }) },
        (e) => { if (!stale) setGot({ key, quotes: [], error: errorText(e) }) },
      )
    }, 250)
    return () => { stale = true; clearTimeout(t) }
    // reqs приходят новыми объектами на каждый рендер — сравниваем по содержимому.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])

  return got.key === key ? { quotes: got.quotes, error: got.error, retry } : { quotes: [], error: null, retry }
}
