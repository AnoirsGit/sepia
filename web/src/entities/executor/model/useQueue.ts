import { useEffect } from 'react'
import { create } from 'zustand'
import type { Run, RunDetail } from '@contract'
import { usePipelines } from '@/entities/pipeline/model/store'
import { FEED_LIMIT, useRuns } from '@/entities/run/model/store'
import { api } from '@/shared/api'
import { waitCause } from '../lib/cause'
import { queueOf } from '../lib/queue'
import { deepKey, seenQueue, withOld } from '../lib/sources'
import { busyOf } from '../lib/strip'
import { useExecutor } from './store'

/** Прогоны целиком, а не последние. `feed` — лента, которая стояла, когда они пришли: сменилась — свежее уже она. */
const useAll = create<{ list: Run[] | null; feed: RunDetail[] | null; asked: string | null }>(() => ({ list: null, feed: null, asked: null }))

export async function loadAllRuns(): Promise<void> {
  const list = await api.listRuns()
  useAll.setState({ list, feed: useRuns.getState().feed })
}

/** Отменили или разрешили задание — перечитать и ленту, и старое за её краем: само по себе оно о себе не напомнит. */
export async function refreshQueue(): Promise<void> {
  useAll.setState({ asked: null })
  await useRuns.getState().refresh()
}

/**
 * Очередь одна на все экраны — главный, шапку и «Видеокарту»: порядок, место, время начала и причина ожидания у них общие.
 * `live` — страница сама опрашивает карту и список прогонов («Видеокарта»); остальные своего таймера не заводят и просят
 * только то, чего не видно по ленте.
 */
export function useQueue(live = false) {
  const ex = useExecutor((s) => s.executor)
  const snap = useExecutor((s) => s.queue)
  const { feed, runs: recent, gpu } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const all = useAll()
  const now = Date.now()

  // Списком целиком пользуется только страница, которая его опрашивает: в ленте прогон и его строка меняются разом.
  const runs = live && all.list && all.feed === feed ? all.list : withOld(recent, all.list, FEED_LIMIT)
  const mine = busyOf(runs, pipelines, 0, null) === 'mine'
  const queue = live ? snap : seenQueue(gpu, snap, mine)

  const deep = live ? null : deepKey(recent, runs, FEED_LIMIT, now)
  // Ключ общий на все экраны, поэтому двое на одной странице не спросят дважды; не ответили — спросим со следующей лентой.
  useEffect(() => {
    if (!deep || useAll.getState().asked === deep) return
    useAll.setState({ asked: deep })
    void loadAllRuns().catch(() => useAll.setState({ asked: null }))
  }, [deep, feed])
  // Ушёл со страницы (например, разрешить цену) и вернулся — список спрашиваем заново.
  useEffect(() => () => useAll.setState({ asked: null }), [])

  // В ComfyUI кто-то ждёт — узнать, чужое ли: от этого зависит «≈» или «не раньше». Спрашиваем, когда что-то сдвинулось.
  const running = gpu?.queueRunning ?? 0, pending = gpu?.queuePending ?? 0
  useEffect(() => { if (!live && pending > 0) void useExecutor.getState().lookQueue() }, [live, running, pending, ex?.state])

  const view = queueOf({ runs, pipelines, ex, queue, now })
  return { ...view, runs, now, cause: waitCause(view, ex, now) }
}
export type Queue = ReturnType<typeof useQueue>
