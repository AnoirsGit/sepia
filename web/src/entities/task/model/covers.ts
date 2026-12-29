import { useEffect, useMemo } from 'react'
import type { Step } from '@contract'
import { inputThumb, originalUrl, resultThumb } from '@/shared/api'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useHistory, withFeed } from '@/entities/run/model/history'
import { useRuns } from '@/entities/run/model/store'
import { coversOf, type Covers } from '../lib/covers'

// Ролик на обложке играет кадром самого файла: превью у него — картинка, в <video> она не откроется.
const urls = {
  original: (name: string, kind: 'image' | 'video') => (kind === 'image' ? inputThumb(name) : originalUrl(name)),
  result: (r: NonNullable<Step['result']>) => (r.kind === 'image' ? resultThumb(r) : null) ?? r.url,
}

/**
 * Обложки задач и стилей. Историю просит сам: первый, кому она нужна, её и загрузит. `need: false` — пока не нужна: меню
 * есть на каждой странице, а сто прогонов с шагами ради закрытого меню тянуть незачем.
 */
export function useCovers(need = true): Covers {
  const { list, loaded, load } = useHistory()
  const feed = useRuns((s) => s.feed)
  const pipelines = usePipelines((s) => s.pipelines)
  useEffect(() => { if (need && !loaded) void load() }, [need, loaded, load])
  return useMemo(() => coversOf(withFeed(list, feed), pipelines, urls), [list, feed, pipelines])
}
