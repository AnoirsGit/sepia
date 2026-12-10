// Шаг 13и: сценарий экзамена и его проигрыватель. Сценарий — JSON-файл в scenarios/: что за мир, какие поломки,
// что делает агент (вызовы инструментов MCP) и что делает мир (убить воркер, заморозить, подождать запрос на проводе).
//
// Агент здесь — записанная траектория, а не модель: эталонное решение задачи (урок roadmap-ai-native/09-evals, п. 1).
// Оно доказывает, что задача решаема и оценщик настроен верно; поле `task` — та же задача словами для живого агента.
// Оценку траектория не ставит: её ставит оценщик по базе (grader.ts). Здесь проверяется только, что сценарий
// «состоялся»: поломки правда случились, ожидания дождались, вызов, который должен был упасть, упал. Сценарий, в
// котором поломка не сработала, проходит ничего не доказав — такой зелёный цвет хуже красного.
import type { Client } from '@modelcontextprotocol/client'
import type { FaultRule } from './faults.ts'
import type { Expect } from './grader.ts'
import type { World, WorldSpec } from './world.ts'

export type Step =
  /** Вызов инструмента MCP. `"$имя"` в аргументах — id прогона, сохранённый раньше через `save`. */
  | { call: string; args?: Record<string, unknown>; client?: string; save?: string; expect?: 'ok' | 'error' }
  /** Агент ждёт wait_run в цикле, пока прогон не закончится. */
  | { wait: 'final'; run: string; client?: string; timeoutS?: number }
  /** Агент ждёт wait_run в цикле, пока в журнале прогона не появится событие этого вида. */
  | { waitEvent: string; run: string; client?: string; timeoutS?: number }
  /** Несколько шагов одновременно: два агента наперегонки. */
  | { parallel: Step[] }
  /** Мир: воркер — запустить, убить kill -9, заморозить SIGSTOP, разморозить SIGCONT. */
  | { world: 'start' | 'kill' | 'pause' | 'resume'; worker: string }
  /** Мир: дождаться, пока на проводе повиснет подходящий запрос (например, задержанная загрузка). */
  | { world: 'inflight'; link: 'comfy' | 'api'; match: string; timeoutS?: number }
  /** Мир: новая поломка с этого места. */
  | { world: 'fault'; link: 'comfy' | 'api'; rule: FaultRule }
  | { world: 'sleep'; ms: number }

export interface Scenario {
  id: string
  title: string
  /** Набор (урок 09, п. 10): regression — обязан быть зелёным, входит в код выхода; capability — найденная дыра. */
  set: 'regression' | 'capability'
  task: string // задача словами — для живого агента на месте записанной траектории
  why: string // откуда сценарий: урок, шаг, случай
  world: WorldSpec
  steps: Step[]
  expect: Expect
}

export interface Played {
  /** Почему сценарий не состоялся; пусто — состоялся. */
  invalid: string[]
  /** Короткий ход: вызов → ответ (isError) — для разбора, не для оценки. */
  trace: string[]
}

type ToolResult = { content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, any>; isError?: boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function play(w: World, sc: Scenario): Promise<Played> {
  const saved = new Map<string, string>()
  const invalid: string[] = []
  const trace: string[] = []
  const subst = (v: unknown): unknown => {
    if (typeof v === 'string' && v.startsWith('$')) {
      const id = saved.get(v.slice(1))
      if (!id) throw new Error(`нет сохранённого прогона «${v.slice(1)}»`)
      return id
    }
    if (Array.isArray(v)) return v.map(subst)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(x)]))
    return v
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => (await c.callTool({ name, arguments: args })) as ToolResult
  const text = (r: ToolResult) => (r.content ?? []).map((x) => x.text ?? '').join(' ').split('\n')[0]!.slice(0, 160)

  /** wait_run в цикле — как агент: с курсором из прошлого ответа, пока условие не выполнится или не выйдет срок. */
  const waitLoop = async (c: Client, runId: string, done: (r: ToolResult, types: string[]) => boolean, timeoutS: number): Promise<boolean> => {
    const until = Date.now() + timeoutS * 1000
    let cursor = 0
    while (Date.now() < until) {
      const r = await call(c, 'wait_run', { runId, lastEventId: cursor, timeoutSeconds: Math.max(1, Math.min(5, Math.ceil((until - Date.now()) / 1000))) })
      if (r.isError) { trace.push(`wait_run → ошибка: ${text(r)}`); return false }
      const sc = r.structuredContent ?? {}
      cursor = sc.lastEventId ?? cursor
      if (done(r, (sc.events ?? []).map((e: { type: string }) => e.type))) return true
    }
    return false
  }

  const run1 = async (s: Step, i: string): Promise<void> => {
    if ('parallel' in s) { await Promise.all(s.parallel.map((x, k) => run1(x, `${i}.${k + 1}`))); return }
    if ('call' in s) {
      const c = await w.client(s.client ?? 'a')
      const r = await call(c, s.call, subst(s.args ?? {}) as Record<string, unknown>)
      trace.push(`${i} ${s.client ?? 'a'}: ${s.call} → ${r.isError ? 'ошибка' : 'ок'}: ${text(r)}`)
      const want = s.expect ?? 'ok'
      if ((want === 'error') !== (r.isError === true)) invalid.push(`шаг ${i}: ${s.call} ждали ${want === 'error' ? 'ошибку' : 'успех'}, а получили ${r.isError ? `ошибку «${text(r)}»` : 'успех'}`)
      if (s.save && !r.isError) {
        const id = r.structuredContent?.runs?.[0]?.id ?? r.structuredContent?.id
        if (typeof id === 'string') saved.set(s.save, id)
        else invalid.push(`шаг ${i}: в ответе ${s.call} нет id прогона`)
      }
      return
    }
    if ('wait' in s || 'waitEvent' in s) {
      const c = await w.client(s.client ?? 'a')
      const runId = subst(`$${s.run}`) as string
      const want = 'wait' in s ? 'final' : s.waitEvent
      const ok = await waitLoop(c, runId, (r, types) => ('wait' in s ? r.structuredContent?.final === true : types.includes(s.waitEvent)), s.timeoutS ?? 90)
      trace.push(`${i} ${s.client ?? 'a'}: ждал ${want} у ${runId.slice(0, 8)} → ${ok ? 'дождался' : 'не дождался'}`)
      if (!ok) invalid.push(`шаг ${i}: не дождались ${want} за ${s.timeoutS ?? 90} с`)
      return
    }
    switch (s.world) {
      case 'start': w.startWorker(s.worker); break
      case 'kill': case 'pause': case 'resume': await w.signal(s.worker, s.world); break
      case 'sleep': await sleep(s.ms); break
      case 'fault': w.wires[s.link].add(s.rule); break
      case 'inflight': {
        const until = Date.now() + (s.timeoutS ?? 30) * 1000
        while (Date.now() < until && w.wires[s.link].inflight(s.match) === 0) await sleep(20)
        if (w.wires[s.link].inflight(s.match) === 0) invalid.push(`шаг ${i}: запрос «${s.match}» так и не повис на проводе ${s.link}`)
        break
      }
    }
    trace.push(`${i} мир: ${s.world}${'worker' in s ? ` ${s.worker}` : ''}`)
  }

  for (const [k, s] of sc.steps.entries()) {
    try {
      await run1(s, String(k + 1))
    } catch (e) {
      invalid.push(`шаг ${k + 1}: ${e instanceof Error ? e.message : String(e)}`)
      break
    }
  }
  await sleep(sc.world.settleMs ?? 300)
  // Каждая поломка сценария должна была сработать: иначе он проверял мир без поломки.
  for (const link of ['comfy', 'api'] as const) {
    for (const f of w.wires[link].fired()) if (f.hit < (f.rule.times === 0 ? 1 : (f.rule.times ?? 1))) invalid.push(`поломка ${link} «${f.rule.match} → ${f.rule.do}» сработала ${f.hit} раз из ${f.rule.times ?? 1}`)
  }
  return { invalid, trace }
}
