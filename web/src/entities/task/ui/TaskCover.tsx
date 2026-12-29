import { useEffect, useState } from 'react'
import type { TaskId } from '@contract'
import { BeforeAfter } from '@/shared/ui/BeforeAfter'
import type { Cover } from '../lib/covers'
import { TaskIcon } from './TaskIcon'

/** Обложка задачи: «до / после» из своего прогона, а пока прогона нет — значок на спокойной подложке. */
export function TaskCover({ id, cover, className = '' }: { id: TaskId; cover: Cover | undefined; className?: string }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [cover?.after])
  return cover && !broken
    ? <BeforeAfter before={cover.before} after={cover.after} kind={cover.kind} onBroken={() => setBroken(true)} className={className} />
    : <span className={`grid place-items-center bg-raise text-mute ${className}`}><TaskIcon id={id} size={26} /></span>
}
