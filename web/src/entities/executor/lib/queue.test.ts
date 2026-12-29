import { describe, expect, it } from 'vitest'
import type { ComfyJob, ComfyQueue, Executor, Pipeline, Run } from '@contract'
import { queueOf, runLeft, startText } from './queue'

const NOW = new Date(2026, 11, 2, 20, 0, 0).getTime()
const P = [
  { id: 'upscale', estSeconds: 10, params: [{ name: 'image', type: 'image' }], each: { param: 'image', max: 100 } },
  { id: 'banner', estSeconds: 60, params: [] },
  { id: 'voice', estSeconds: 99, estPerChar: 0.5, params: [{ name: 'line', type: 'text' }], each: { param: 'line', max: 50 } },
] as unknown as Pipeline[]
const run = (id: string, p: Partial<Run>): Run => ({
  id, pipelineId: 'upscale', status: 'queued', steps: 1, doneSteps: 0, spentCredits: 0, items: [], params: {}, position: null, error: null, reason: null, createdAt: new Date(NOW - 60_000).toISOString(), ...p,
}) as unknown as Run
const ex = (p: Partial<Executor> = {}): Executor => ({ name: 'pc', state: 'ready', reason: '', since: null, comfyOwned: true, vramUsedMb: null, vramTotalMb: null, desired: 'auto', holdUntil: null, heartbeatAt: null, ...p })
const job = (p: Partial<ComfyJob>): ComfyJob => ({ id: 'j', status: 'running', source: 'sepia', createdAt: null, ...p })
const queue = (running: ComfyJob[], pending: ComfyJob[] = []): ComfyQueue => ({ state: 'ready', at: null, running, pending })
const of = (runs: Run[], o: { ex?: Executor | null; queue?: ComfyQueue | null } = {}) => queueOf({ runs, pipelines: P, ex: o.ex === undefined ? ex() : o.ex, queue: o.queue ?? null, now: NOW })
const secs = (at: number | null) => (at === null ? null : Math.round((at - NOW) / 1000))

describe('сколько осталось прогону', () => {
  it('ничего не готово — по описанию пайплайна', () => expect(runLeft(run('a', { steps: 4 }), P[0], null)).toBe(40))
  it('есть готовые шаги — по ним, а не по описанию', () => {
    expect(runLeft(run('a', { steps: 4, doneSteps: 2, spentCredits: 40 }), P[0], null)).toBe(40)
  })
  it('процент текущего шага вычитается', () => expect(runLeft(run('a', { steps: 2 }), P[0], 50)).toBe(15))
  it('строки текста — по знакам', () => expect(runLeft(run('a', { pipelineId: 'voice', steps: 2, items: ['1234567890', '1234567890'] }), P[2], null)).toBe(10))
  it('пайплайна не знаем — не выдумываем', () => expect(runLeft(run('a', { pipelineId: 'gone' }), undefined, null)).toBeNull())
})

describe('очередь', () => {
  it('порядок — по месту в очереди, у кого его нет — в конце', () => {
    const v = of([run('c', { position: null }), run('b', { position: 2 }), run('a', { position: 1 })])
    expect(v.next.map((n) => n.run.id)).toEqual(['a', 'b', 'c'])
  })
  it('время начала: остаток идущего, дальше по цепочке', () => {
    const v = of([
      run('now', { status: 'running', steps: 3, doneSteps: 1, spentCredits: 10 }),
      run('a', { position: 2, pipelineId: 'banner' }), run('b', { position: 3 }),
    ], { queue: queue([job({ runId: 'now', progress: { value: 1, max: 2, percent: 50 } })]) })
    expect(v.active[0]).toMatchObject({ percent: 50, done: 50, left: 15 })
    expect(v.next.map((n) => secs(n.startAt))).toEqual([15, 75])
    expect(secs(v.freeAt)).toBe(85)
    expect(v.atLeast).toBe(false)
  })
  it('свой прогон, убранный из «Работ», — не «ничего не считается» и не чужая задача', () => {
    const v = of([run('a', {})], { queue: queue([job({ runId: 'hidden' })]) })
    expect(v.unlisted.map((j) => j.runId)).toEqual(['hidden'])
    expect(v.foreign.running).toEqual([])
    expect(v.atLeast).toBe(true)
    expect(of([run('a', { status: 'running' })], { queue: queue([job({ runId: 'a' })]) }).unlisted).toEqual([])
  })
  it('ждущий согласия в очереди не стоит и никого не держит', () => {
    const v = of([run('ask', { status: 'waiting_approval' }), run('a', { position: 1 })])
    expect(v.asking.map((r) => r.id)).toEqual(['ask'])
    expect(secs(v.next[0]!.startAt)).toBe(0)
  })
  it('чужая задача в ComfyUI: время — только «не раньше», и сказано почему', () => {
    const v = of([run('a', { position: 1 })], { queue: queue([], [job({ status: 'pending', source: 'чужая' })]) })
    expect(v.atLeast).toBe(true)
    expect(v.why).toMatch(/не из sepia/)
    expect(v.foreign.pending).toHaveLength(1)
  })
  it('пауза: счёт от её конца, но не «не раньше» — конец паузы известен', () => {
    const until = NOW + 3600_000
    const v = of([run('a', { position: 1 })], { ex: ex({ state: 'held', holdUntil: new Date(until).toISOString() }) })
    expect(v.next[0]!.startAt).toBe(until)
    expect(v.atLeast).toBe(false)
  })
  it('карта просыпается — «не раньше»; не запускается или не в сети — времени нет вовсе', () => {
    expect(of([run('a', { position: 1 })], { ex: ex({ state: 'starting' }) }).atLeast).toBe(true)
    for (const state of ['failed', 'offline'] as const) {
      const v = of([run('a', { position: 1 })], { ex: ex({ state }) })
      expect(v.next[0]!.startAt).toBeNull()
      expect(v.why).toBeTruthy()
    }
    expect(of([run('a', { position: 1 })], { ex: null }).next[0]!.startAt).toBeNull()
  })
  it('длина одного неизвестна — у следующих за ним времени нет, у него самого есть', () => {
    const v = of([run('a', { position: 1, pipelineId: 'gone' }), run('b', { position: 2 })])
    expect(secs(v.next[0]!.startAt)).toBe(0)
    expect(v.next[1]!.startAt).toBeNull()
  })
  it('прогон с ошибкой в очереди сам не пойдёт: времени нет, остальных не задерживает', () => {
    const v = of([run('bad', { position: 1, error: 'обработчик выключен' }), run('b', { position: 2 })])
    expect(v.next.map((n) => secs(n.startAt))).toEqual([null, 0])
  })
})

describe('время начала словами', () => {
  const at = (h: number, m: number, day = 2) => new Date(2026, 11, day, h, m).getTime()
  it('сегодня, завтра и позже', () => {
    expect(startText(at(20, 47), false, NOW)).toBe('≈ 20:47')
    expect(startText(at(3, 10, 3), false, NOW)).toBe('завтра ≈ 03:10')
    expect(startText(at(3, 10, 5), false, NOW)).toBe('05.12 ≈ 03:10')
  })
  it('«не раньше» — когда впереди неизвестное', () => {
    expect(startText(at(20, 47), true, NOW)).toBe('не раньше 20:47')
    expect(startText(at(3, 10, 3), true, NOW)).toBe('завтра, не раньше 03:10')
  })
  it('меньше минуты — без часов', () => expect(startText(NOW + 20_000, false, NOW)).toBe('вот-вот'))
})
