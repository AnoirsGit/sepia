import { useEffect, useState } from 'react'
import type { Pipeline, Run } from '@contract'
import { mediaParam } from '@/entities/pipeline/lib/media'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { inputThumb, originalUrl } from '@/shared/api'

/** Исходник прогона маленькой картинкой: в очереди своё узнают глазами. Файла нет или не открылся — значок задачи. */
export function RunThumb({ run, pipeline }: { run: Run; pipeline: Pipeline | undefined }) {
  const media = pipeline && mediaParam(pipeline)
  const name = media ? (pipeline.each?.param === media.name ? run.items[0] : run.params[media.name]) : undefined
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [name])
  const cls = 'size-11 shrink-0 rounded-lg bg-raise object-cover'
  if (!media || name === undefined || bad) return <span aria-hidden className={`grid place-items-center text-mute ${cls}`}><TaskIcon id={pipeline?.task ?? 'other'} size={20} /></span>
  return media.type === 'video'
    ? <video src={`${originalUrl(String(name))}#t=0.1`} muted preload="metadata" onError={() => setBad(true)} className={cls} />
    : <img src={inputThumb(String(name), 96)} alt="" loading="lazy" onError={() => setBad(true)} className={cls} />
}
