import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { ComfyJob, ComfyQueue, Executor, GpuStatus } from '@contract'
import { formatClock } from '@/shared/lib/format'

const STATE: Record<Executor['state'], string> = {
  ready: 'работает', starting: 'запускается', sleeping: 'спит', held: 'пауза', external: 'работает, запущен не sepia', failed: 'не запускается', offline: 'sepia-gate молчит',
}

/** Всё, что нужно, когда что-то пошло не так: кто запустил ComfyUI, когда был последний ответ и что в его собственной очереди. */
export function TechDetails({ ex, gpu, queue, label }: { ex: Executor | null; gpu: GpuStatus | null; queue: ComfyQueue | null; label: (j: ComfyJob) => string }) {
  const jobs = [...(queue?.running ?? []), ...(queue?.pending ?? [])]
  const on = ex?.state === 'ready' || ex?.state === 'external'
  const rows: Array<[string, ReactNode]> = [
    ['Устройство', gpu?.device ?? 'ComfyUI не ответил'],
    ['ComfyUI', ex ? `${STATE[ex.state]}${ex.since ? ` с ${formatClock(ex.since)}` : ''}${ex.reason && ex.reason !== STATE[ex.state] ? ` · ${ex.reason}` : ''}` : 'нет данных'],
    ...(on ? [['Кто запустил', ex.comfyOwned ? 'sepia: сама и погасит, когда работы нет' : 'человек или другая программа: sepia его не гасит'] as [string, string]] : []),
    ['Сторож sepia-gate', ex?.heartbeatAt ? `отвечал в ${formatClock(ex.heartbeatAt, true)}` : 'не отвечал'],
    ['Снимок очереди', queue?.at ? `сделан в ${formatClock(queue.at, true)}` : 'снимка нет'],
  ]
  return (
    <details className="mt-10 border-t border-line pt-4">
      <summary className="fold py-1 text-[14px] font-medium">Технические подробности <span className="font-normal text-mute max-sm:hidden">— ComfyUI, сторож, сырая очередь</span></summary>
      <div className="mt-4 grid items-start gap-6 lg:grid-cols-2">
        <dl className="card rows m-0 text-[13px]">
          {rows.map(([k, v]) => <div key={k} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[10rem_1fr]"><dt className="text-mute">{k}</dt><dd className="num m-0 break-words">{v}</dd></div>)}
        </dl>
        <div>
          <div className="card overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Очередь ComfyUI</th><th>Чья</th><th>Стоит</th><th className="n">Ход</th></tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className={j.source === 'sepia' ? '' : 'text-mute'}>
                    <td>{j.runId ? <Link to={`/runs/${j.runId}`} className="underline-offset-4 hover:underline">{label(j)}</Link> : label(j)}</td>
                    <td>{j.source}</td>
                    <td className="num whitespace-nowrap">{j.createdAt ? `с ${formatClock(j.createdAt)}` : '—'}</td>
                    <td className="n">{j.progress ? `${j.progress.percent}%` : j.status === 'running' ? 'идёт' : 'ждёт'}</td>
                  </tr>
                ))}
                {jobs.length === 0 && <tr><td colSpan={4} className="text-mute">Пусто.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12px] text-mute">Проценты есть только у задач sepia: ComfyUI присылает их лишь тому, кто поставил задачу.</p>
        </div>
      </div>
    </details>
  )
}
