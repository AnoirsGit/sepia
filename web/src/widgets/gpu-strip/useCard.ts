import { useEffect, useState } from 'react'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useExecutor } from '@/entities/executor/model/store'
import { busyOf, cardHelp, memoryOf, stripOf } from '@/entities/executor/lib/strip'

/** Секундомер для «запускается… 0:23» и «пауза до …»: перерисовка раз в секунду, только пока это нужно. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

/** Карта словами: одно и то же состояние для шапки и для страницы «Видеокарта». */
export function useCard() {
  const ex = useExecutor((s) => s.executor)
  const error = useExecutor((s) => s.error)
  const gpu = useRuns((s) => s.gpu)
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const now = useNow(ex?.state === 'starting' || ex?.state === 'held')
  const queue = useExecutor((s) => s.queue)
  const busy = busyOf(runs, pipelines, gpu?.queueRunning ?? 0, queue?.running ?? null)
  // Карта занята, а своего прогона в ленте не видно — только тогда спрашиваем очередь, чья это задача. `gpu` новый на
  // каждый опрос ленты: ответ не старше её.
  const unclear = busyOf(runs, pipelines, gpu?.queueRunning ?? 0, null) === 'some'
  useEffect(() => { if (unclear) void useExecutor.getState().lookQueue() }, [unclear, gpu])
  return { ex, gpu, busy, strip: stripOf(ex, now, error, busy), help: cardHelp(ex, busy, error), memory: memoryOf(ex, gpu) }
}
