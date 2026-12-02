import { useCallback, useEffect, useRef, useState } from 'react'
import type { FsListing, Places } from '@contract'
import { api, errorText } from '@/shared/api'

/** Список папки. Файлы — от новых к старым: превью «последних файлов» берутся сверху. */
export function useFsList(root: string, path: string) {
  const [data, setData] = useState<FsListing | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let dead = false
    setError(null)
    api.fsList(root, path, 'new').then(
      (l) => { if (!dead) setData(l) },
      (e) => { if (!dead) { setData(null); setError(errorText(e)) } },
    )
    return () => { dead = true }
  }, [root, path, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  // Пока грузится новая папка, старый список остаётся на экране: без мигания пустотой.
  const stale = data && (data.root !== root || data.path !== path)
  return { data, error, loading: !error && (!data || !!stale), reload }
}

export function usePlaces() {
  const [places, setPlaces] = useState<Places | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let dead = false
    api.listPlaces().then((p) => { if (!dead) setPlaces(p) }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
  }, [tick])
  return { places, error, reload: useCallback(() => setTick((n) => n + 1), []) }
}

/** Сработало ли «элемент на экране»: превью папок грузим, только когда их видно. */
export function useVisible<T extends Element>() {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect() } }, { rootMargin: '120px' })
    io.observe(el)
    return () => io.disconnect()
  }, [seen])
  return { ref, seen }
}

/** Корни — один раз за сессию страницы (файл roots.json на сервере меняется редко и только руками). */
let rootsPromise: Promise<import('@contract').FsRoot[]> | null = null
export function useRoots() {
  const [roots, setRoots] = useState<import('@contract').FsRoot[]>([])
  useEffect(() => {
    rootsPromise ??= api.fsRoots()
    let dead = false
    rootsPromise.then((r) => { if (!dead) setRoots(r) }, () => { rootsPromise = null })
    return () => { dead = true }
  }, [])
  return roots
}
