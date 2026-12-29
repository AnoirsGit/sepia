import { useEffect, useMemo } from 'react'
import type { Step } from '@contract'
import { api, isDemo, originalUrl } from '@/shared/api'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useHistory, withFeed } from '@/entities/run/model/history'
import { useRuns } from '@/entities/run/model/store'
import { coversOf, type Covers } from '../lib/covers'

/** Маленькое превью результата: обложке незачем тянуть 4K. У подделки превью нет — там сам файл. */
const small = (r: NonNullable<Step['result']>) => (isDemo || r.kind === 'video' ? r.url : api.fsThumbUrl(r.root ?? 'outputs', r.path, 320))

/** Обложки задач и стилей. Историю просит сам: первый, кому она нужна, её и загрузит. */
export function useCovers(): Covers {
  const { list, loaded, load } = useHistory()
  const feed = useRuns((s) => s.feed)
  const pipelines = usePipelines((s) => s.pipelines)
  useEffect(() => { if (!loaded) void load() }, [loaded, load])
  return useMemo(() => coversOf(withFeed(list, feed), pipelines, { original: originalUrl, result: small }), [list, feed, pipelines])
}
