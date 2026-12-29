import { useEffect, useMemo, useState } from 'react'
import type { RunDetail } from '@contract'
import { api } from '@/shared/api'
import { useHistory } from '@/entities/run/model/history'
import { useRuns } from '@/entities/run/model/store'
import { findStep, type Found } from '../lib/stepInfo'
import type { LbCandidate } from './store'

/**
 * Шаг открытого варианта: сначала лента, потом история, а старый прогон, открытый по ссылке, спрашиваем у сервера один
 * раз. Не нашёлся — null: панель покажет то, что знает о самом файле.
 */
export function useStep(cand: LbCandidate): Found | null {
  const feed = useRuns((s) => s.feed)
  const history = useHistory((s) => s.list)
  const [asked, setAsked] = useState<RunDetail | null>(null)
  const found = useMemo(() => findStep(cand, [...feed, ...history, ...(asked ? [asked] : [])]), [cand, feed, history, asked])
  const missing = found ? null : cand.star?.runId ?? null
  useEffect(() => {
    if (!missing) return
    let dead = false
    api.getRun(missing).then((d) => { if (!dead) setAsked(d) }, () => { /* нет ответа — обойдёмся сведениями о файле */ })
    return () => { dead = true }
  }, [missing])
  return found
}
