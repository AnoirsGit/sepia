import { describe, expect, it } from 'vitest'
import type { ComfyJob, Executor, ExecutorState, Pipeline, Run } from '@contract'
import { waitCause } from './cause'
import { queueOf } from './queue'

const NOW = new Date(2026, 11, 2, 20, 0, 0).getTime()
const P = [{ id: 'up', estSeconds: 10, params: [] }] as unknown as Pipeline[]
const run = (id: string, p: Partial<Run> = {}): Run => ({
  id, pipelineId: 'up', status: 'queued', steps: 1, doneSteps: 0, spentCredits: 0, items: [], params: {}, position: 1, error: null, reason: null, createdAt: new Date(NOW - 5000).toISOString(), ...p,
}) as unknown as Run
const ex = (state: ExecutorState, p: Partial<Executor> = {}): Executor => ({ name: 'pc', state, reason: '', since: null, comfyOwned: true, vramUsedMb: null, vramTotalMb: null, desired: 'auto', holdUntil: null, heartbeatAt: null, ...p })
const job = (p: Partial<ComfyJob>): ComfyJob => ({ id: 'j', status: 'running', source: 'чужая', createdAt: null, ...p })
const cause = (runs: Run[], e: Executor | null, running: ComfyJob[] = [], pending: ComfyJob[] = []) =>
  waitCause(queueOf({ runs, pipelines: P, ex: e, queue: { state: 'ready', at: null, running, pending }, now: NOW }), e, NOW)
const going = run('now', { status: 'running' })

describe('почему очередь стоит — одна причина на весь список', () => {
  it('ждать некому — и причины нет', () => {
    expect(cause([], ex('held'))).toBeNull()
    expect(cause([run('ask', { status: 'waiting_approval' })], ex('sleeping'))).toBeNull()
  })
  it('всё идёт своим чередом — тоже нет: номера и времени хватает', () => {
    expect(cause([going, run('a')], ex('ready'))).toBeNull()
    expect(cause([run('a')], ex('ready'))).toBeNull()
  })
  it('пауза: до какого часа и кнопка «снять» — даже когда ПК с картой молчит, паузу держит сервер', () => {
    const holdUntil = new Date(2026, 11, 2, 23, 45).toISOString()
    for (const state of ['held', 'offline'] as const) {
      expect(cause([run('a')], ex(state, { holdUntil }))).toMatchObject({ id: 'held', title: 'Пауза до 23:45', act: 'release' })
    }
  })
  it('спит и запускается — кнопки нет: начнётся само, и это сказано', () => {
    for (const state of ['sleeping', 'starting'] as const) {
      const c = cause([run('a')], ex(state))!
      expect(c.act).toBeNull()
      expect(c.text).toMatch(/сам/)
    }
  })
  it('не запускается — попробовать ещё раз; нет связи — ждать, задания целы', () => {
    expect(cause([run('a')], ex('failed'))).toMatchObject({ id: 'failed', act: 'start' })
    expect(cause([run('a')], ex('offline'))!.text).toMatch(/npm run gate.*начнутся сами/)
    // Воркер умеет считать и без сведений о карте: что-то идёт — значит, обрыва нет, не видно только времени.
    expect(cause([going, run('a')], ex('offline'))!.title).toMatch(/Не видно/)
  })
  it('карта занята чужим; чужое впереди своего — разные слова', () => {
    expect(cause([run('a')], ex('external'), [job({})])).toMatchObject({ id: 'foreign' })
    expect(cause([going, run('a')], ex('ready'), [job({ source: 'sepia', runId: 'now' })], [job({ status: 'pending' })])).toMatchObject({ id: 'behind' })
  })
  it('досчитывается прогон, убранный из «Работ», — его можно открыть', () => {
    expect(cause([run('a')], ex('ready'), [job({ source: 'sepia', runId: 'hidden' })])).toMatchObject({ id: 'unlisted', runId: 'hidden' })
  })
  it('карта свободна, а задание не берут — сказано, что выключено и как включить', () => {
    const c = cause([run('a', { createdAt: new Date(NOW - 300_000).toISOString() })], ex('ready'))!
    expect(c.id).toBe('unclaimed')
    expect(c.text).toMatch(/обработчик/)
    expect(c.text).toMatch(/npm run worker/)
  })
  it('внутренних слов нет ни в одной причине', () => {
    const all = (['held', 'sleeping', 'starting', 'failed', 'offline'] as const).map((s) => cause([run('a')], ex(s, { reason: 'sepia-gate молчит' }))!)
    // Команда в кавычках — не жаргон, а то, что надо набрать: её из проверки вынимаем.
    for (const c of all) expect(`${c.title} ${c.text}`.replace(/«npm run \w+»/g, '')).not.toMatch(/gate|воркер|служб/i)
  })
})
