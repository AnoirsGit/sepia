// Шаг 3: голова sepia-gate на подделках — часы свои, systemctl и ComfyUI подставные. Ни базы, ни настоящих служб.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MISSING_UNIT, newMemory, parseLive, tagJobs, tick, type ComfyView, type GateIO, type GateTimes, type RawJob, type UnitInfo } from '../src/gate.ts'
import { clockOf, type Control, type Publish } from '../src/executor.ts'
import { listenerPid, systemdUnit } from '../src/gate-io.ts'

const MIN = 60_000
const T0 = Date.parse('2026-12-02T12:00:00Z')
const TIMES: GateTimes = { freeAfterMs: 2 * MIN, stopAfterMs: 20 * MIN, recentMs: 10 * MIN, startTimeoutMs: 4 * MIN, retryMs: 5 * MIN }
const MAIN_PID = 4242

/** Мир-подделка: поля можно менять между оборотами, вызовы — считаются. */
function rig(opts: { installed?: boolean; times?: GateTimes } = {}) {
  const w = {
    now: T0,
    control: { desired: 'auto', desiredAtMs: null, holdUntilMs: null } as Control,
    load: { demand: 0, busy: 0 },
    unit: { installed: opts.installed ?? true, active: 'inactive', mainPid: null, detail: '' } as UnitInfo,
    comfy: { up: false, running: [] as RawJob[], pending: [] as RawJob[], lastFinishedMs: null as number | null, listenerPid: null as number | null },
    ours: new Map<string, { runId: string; seq: number }>(),
    startError: null as string | null,
    startGate: null as null | (() => void), // пока не вызван — systemctl start «висит», как при ожидании ExecStartPost
    calls: { start: 0, stop: 0, free: 0, resetFailed: 0, clearUp: 0, clearHold: 0 },
    published: [] as Publish[],
  }
  const io: GateIO = {
    now: () => w.now,
    log: () => {},
    store: {
      control: async () => ({ ...w.control }),
      load: async () => ({ ...w.load }),
      ourJobs: async () => w.ours,
      publish: async (p) => { w.published.push(p) },
      clearUp: async () => { w.calls.clearUp++; if (w.control.desired === 'up') w.control.desired = 'auto' },
      clearHold: async () => { w.calls.clearHold++; w.control = { ...w.control, desired: 'auto', holdUntilMs: null } },
    },
    comfy: {
      probe: async () => ({ ...w.comfy, vramUsedMb: 9000, vramTotalMb: 16000 }),
      free: async () => { w.calls.free++ },
    },
    unit: {
      show: async () => ({ ...w.unit }),
      start: async () => {
        w.calls.start++
        if (w.startError) { w.unit.active = 'failed'; w.unit.detail = 'start-limit-hit'; throw new Error(w.startError) }
        w.unit.active = 'activating'; w.unit.mainPid = MAIN_PID
        await new Promise<void>((r) => { w.startGate = r })
        w.unit.active = 'active'; w.comfy.up = true; w.comfy.listenerPid = MAIN_PID
      },
      stop: async () => { w.calls.stop++; w.unit.active = 'inactive'; w.unit.mainPid = null; w.comfy.up = false; w.comfy.listenerPid = null },
      resetFailed: async () => { w.calls.resetFailed++; if (w.unit.active === 'failed') w.unit.active = 'inactive' },
    },
  }
  const mem = newMemory(w.now)
  const times = opts.times ?? TIMES
  const step = async (ms = 3000) => { w.now += ms; return tick(io, mem, times) }
  /** ComfyUI поднят нашей службой и уже ответил. */
  const bootOwned = () => { w.unit.active = 'active'; w.unit.mainPid = MAIN_PID; w.comfy.up = true; w.comfy.listenerPid = MAIN_PID }
  return { w, io, mem, step, bootOwned }
}
const flush = () => new Promise<void>((r) => setImmediate(r))

test('нет работы и ComfyUI выключен — спит, службу не трогает', async () => {
  const r = rig()
  const d = await r.step()
  assert.equal(d.state, 'sleeping')
  assert.match(d.reason, /подниму, когда будет работа/)
  assert.equal(r.w.calls.start, 0)
})

test('появился прогон в очереди — службу запускают один раз, пока старт идёт: «запускается», потом «работает»', async () => {
  const r = rig()
  await r.step()
  r.w.load = { demand: 1, busy: 0 }
  let d = await r.step()
  await flush()
  assert.equal(d.state, 'starting')
  assert.equal(r.w.calls.start, 1)
  d = await r.step()
  assert.equal(d.state, 'starting', 'служба активируется — ждём')
  d = await r.step()
  assert.equal(r.w.calls.start, 1, 'второй раз не просим, пока первый вызов не вернулся')
  r.w.startGate!() // ExecStartPost дождался ответа ComfyUI
  await flush()
  d = await r.step()
  assert.equal(d.state, 'ready')
  assert.equal(d.owned, true, 'порт слушает главный процесс нашей службы')
  assert.equal(r.w.published.at(-1)!.vramUsedMb, 9000)
})

test('кнопка «Запустить» без работы тоже запускает; исполненная — снимается, дальше автоматика', async () => {
  const r = rig()
  r.w.control = { desired: 'up', desiredAtMs: T0, holdUntilMs: null }
  await r.step()
  await flush()
  assert.equal(r.w.calls.start, 1)
  r.w.startGate!(); await flush()
  const d = await r.step()
  assert.equal(d.state, 'ready')
  assert.equal(r.w.calls.clearUp, 1)
  assert.equal(r.w.control.desired, 'auto')
})

test('служба не поднялась: состояние «не запускается» с причиной, повтор не раньше срока, «Запустить» — сразу', async () => {
  const r = rig()
  r.w.startError = 'Job for sepia-comfy.service failed'
  r.w.load = { demand: 1, busy: 0 }
  await r.step(); await flush()
  let d = await r.step()
  assert.equal(d.state, 'failed')
  assert.match(d.reason, /не запускается: Job for sepia-comfy\.service failed/)
  assert.equal(r.w.calls.start, 1)
  for (let i = 0; i < 20; i++) await r.step(3000) // минута — повтора нет
  assert.equal(r.w.calls.start, 1, 'не долбит службу каждый оборот')
  await r.step(5 * MIN); await flush()
  assert.equal(r.w.calls.start, 2, 'через retryMs, пока работа ждёт, — одна попытка')
  assert.equal(r.w.calls.resetFailed, 0, 'автоповтор не сбрасывает start-limit: сбрасывает только «Запустить»')
  r.w.load = { demand: 0, busy: 0 }
  r.w.control = { desired: 'up', desiredAtMs: r.w.now + 1, holdUntilMs: null }
  await r.step(40_000); await flush()
  d = await r.step()
  assert.equal(r.w.calls.start >= 3, true, 'нажали «Запустить» после неудачи — повтор сразу')
})

test('службы нет — failed с причиной «служба не установлена», запуска нет', async () => {
  const r = rig({ installed: false })
  r.w.load = { demand: 3, busy: 0 }
  const d = await r.step()
  assert.equal(d.state, 'failed')
  assert.equal(d.reason, MISSING_UNIT)
  assert.match(d.reason, /sepia-comfy не установлена \(ops\/install\.sh\)/)
  assert.equal(r.w.calls.start, 0)
})

test('служба висит «active», а ComfyUI не отвечает дольше срока — failed, а не вечное «запускается»', async () => {
  const r = rig()
  r.w.load = { demand: 1, busy: 0 }
  await r.step(); await flush()
  const d = await r.step(5 * MIN)
  assert.equal(d.state, 'failed')
  assert.match(d.reason, /не ответил за 240 с/)
})

test('ComfyUI запущен руками (external): сколько ни простаивает — ни /free, ни stop; занят чужой задачей — «занят не нами»', async () => {
  const r = rig()
  r.w.comfy.up = true; r.w.comfy.listenerPid = 99999 // не главный процесс нашей службы
  r.w.unit.mainPid = null
  let d = await r.step()
  assert.equal(d.state, 'external')
  assert.equal(d.owned, false)
  for (let i = 0; i < 60; i++) await r.step(MIN) // час простоя
  assert.equal(r.w.calls.free, 0, 'чужому /free не зовём')
  assert.equal(r.w.calls.stop, 0, 'чужого не гасим')
  assert.equal(r.w.calls.start, 0)
  r.w.comfy.running = [{ id: 'x', status: 'in_progress', createdMs: T0, endedMs: null }]
  d = await r.step()
  assert.equal(d.state, 'external')
  assert.equal(d.reason, 'занят не нами')
  // наши прогоны при этом могут идти: external — не «стоп», воркер такой ComfyUI использует
  r.w.load = { demand: 2, busy: 0 }
  assert.equal((await r.step()).state, 'external')
  assert.equal(r.w.calls.start, 0, 'службу рядом с чужим ComfyUI не запускаем: порт занят')
})

test('external и «Играю»: sepia держит себя, ComfyUI не трогает', async () => {
  const r = rig()
  r.w.comfy.up = true; r.w.comfy.listenerPid = 99999
  r.w.control = { desired: 'hold', desiredAtMs: T0, holdUntilMs: T0 + 3600_000 }
  const d = await r.step()
  assert.equal(d.state, 'held')
  assert.match(d.reason, /запущен не нами, его не трогаю/)
  assert.equal(r.w.calls.stop, 0)
  assert.equal(r.w.calls.free, 0)
})

test('лестница простоя у своего ComfyUI: /free через 2 минуты один раз, стоп через 20', async () => {
  const r = rig()
  r.bootOwned()
  let d = await r.step(30_000)
  assert.equal(d.state, 'ready')
  await r.step(60_000) // 1:30 простоя
  assert.equal(r.w.calls.free, 0)
  await r.step(60_000) // 2:30
  assert.equal(r.w.calls.free, 1)
  for (let i = 0; i < 10; i++) await r.step(MIN) // ещё 10 минут
  assert.equal(r.w.calls.free, 1, 'выгружаем раз за простой, не каждый оборот')
  assert.equal(r.w.calls.stop, 0)
  await r.step(10 * MIN) // 22:30
  assert.equal(r.w.calls.stop, 1)
  d = await r.step()
  assert.equal(d.state, 'sleeping', 'после остановки — снова «спит»')
})

test('работа обнуляет простой: после новой работы /free снова возможен', async () => {
  const r = rig()
  r.bootOwned()
  await r.step(3 * MIN)
  assert.equal(r.w.calls.free, 1)
  r.w.load = { demand: 1, busy: 1 }
  await r.step(30 * MIN)
  assert.equal(r.w.calls.stop, 0, 'очередь sepia не пуста — карту держим, сколько бы ни прошло')
  r.w.load = { demand: 0, busy: 0 }
  await r.step(3 * MIN)
  assert.equal(r.w.calls.free, 2)
})

test('активность — очередь ComfyUI (чужая тоже) держит карту', async () => {
  const r = rig()
  r.bootOwned()
  r.w.comfy.pending = [{ id: 'f', status: 'pending', createdMs: T0, endedMs: null }]
  await r.step(40 * MIN)
  assert.equal(r.w.calls.free + r.w.calls.stop, 0)
  r.w.comfy.pending = []
  await r.step(3 * MIN)
  assert.equal(r.w.calls.free, 1, 'очередь опустела — простой считается с этого момента')
})

test('активность — любая задача, закончившаяся недавно, (даже чужая) сдвигает простой и не даёт погасить', async () => {
  const r = rig({ times: { ...TIMES, stopAfterMs: 5 * MIN } }) // стоп раньше десяти минут: проверяем именно правило «недавно закончилась»
  r.bootOwned()
  await r.step(1 * MIN)
  r.w.comfy.lastFinishedMs = r.w.now // чужая задача закончилась только что
  await r.step(1.5 * MIN)
  assert.equal(r.w.calls.free, 0, 'от конца задачи прошло полторы минуты')
  await r.step(1 * MIN)
  assert.equal(r.w.calls.free, 1, 'ещё через минуту простой от конца задачи ≥ 2 минут — выгрузили')
  await r.step(4 * MIN) // от конца задачи 6,5 мин: простой > 5, но задача моложе 10 минут
  assert.equal(r.w.calls.stop, 0, 'недавняя задача не даёт погасить, даже когда простой уже перевалил порог')
  await r.step(4 * MIN) // 10,5 мин
  assert.equal(r.w.calls.stop, 1)
})

test('«Играю до …»: пока идёт шаг — ждёт и не гасит; шаг кончился — гасит службу; срок вышел — пауза снимается сама', async () => {
  const r = rig()
  r.bootOwned()
  const until = T0 + 3 * 3600_000
  r.w.control = { desired: 'hold', desiredAtMs: T0, holdUntilMs: until }
  r.w.load = { demand: 1, busy: 1 }
  r.w.comfy.running = [{ id: 'step', status: 'in_progress', createdMs: T0, endedMs: null }]
  let d = await r.step()
  assert.equal(d.state, 'held')
  assert.equal(d.reason, `пауза до ${clockOf(until)} · доделываю шаг`)
  assert.equal(r.w.calls.stop, 0)
  r.w.comfy.running = []
  r.w.load = { demand: 1, busy: 0 } // шаг кончился, воркер отпустил прогон; работа в очереди ещё есть
  d = await r.step()
  assert.equal(r.w.calls.stop, 1, 'работа ждёт, но владелец играет — гасим')
  d = await r.step()
  assert.equal(d.state, 'held')
  assert.equal(r.w.calls.start, 0, 'во время паузы ComfyUI не поднимаем, сколько бы работы ни ждало')
  await r.step(3 * 3600_000 + MIN) // срок вышел
  assert.equal(r.w.calls.clearHold, 1)
  d = await r.step(); await flush()
  assert.notEqual(d.state, 'held')
  assert.equal(r.w.calls.start, 1, 'пауза кончилась, работа ждёт — снова поднимаем')
})

test('«Играю» нажали, пока ComfyUI запускается: запуск отменяется (служба наша — гасим)', async () => {
  const r = rig()
  r.w.load = { demand: 1, busy: 0 }
  await r.step(); await flush()
  assert.equal(r.w.unit.active, 'activating')
  r.w.control = { desired: 'hold', desiredAtMs: r.w.now, holdUntilMs: r.w.now + MIN * 60 }
  const d = await r.step()
  assert.equal(d.state, 'held')
  assert.equal(r.w.calls.stop, 1)
})

test('снимок очереди: наша задача — sepia с номером прогона, остальные — чужая; ждущие по времени постановки', () => {
  const job = (id: string, createdMs: number): RawJob => ({ id, status: 'pending', createdMs, endedMs: null })
  const ours = new Map([['mine', { runId: 'r1', seq: 3 }]])
  const q = tagJobs([{ id: 'mine', status: 'in_progress', createdMs: 1000, endedMs: null }], [job('b', 3000), job('mine2', 2000)], new Map([...ours, ['mine2', { runId: 'r2', seq: 1 }]]))
  assert.deepEqual(q.map((j) => [j.id, j.status, j.source]), [['mine', 'running', 'sepia'], ['mine2', 'pending', 'sepia'], ['b', 'pending', 'чужая']])
  assert.equal(q[0]!.runId, 'r1')
  assert.equal(q[0]!.seq, 3)
  assert.equal(q[2]!.runId, undefined, 'у чужой нет ни прогона, ни шага')
})

test('tick кладёт в снимок пометки и «чужая занята»', async () => {
  const r = rig()
  r.bootOwned()
  r.w.comfy.running = [{ id: 'mine', status: 'in_progress', createdMs: T0, endedMs: null }]
  r.w.comfy.pending = [{ id: 'other', status: 'pending', createdMs: T0, endedMs: null }]
  r.w.ours = new Map([['mine', { runId: 'r1', seq: 1 }]])
  await r.step()
  const q = r.w.published.at(-1)!.queue
  assert.deepEqual(q.map((j) => j.source), ['sepia', 'чужая'])
})

test('сообщения websocket ComfyUI: проценты, конец графа, ошибка; превью и лишнее — молча', () => {
  assert.deepEqual(parseLive(JSON.stringify({ type: 'progress', data: { value: 5, max: 20, prompt_id: 'p', node: '12' } })), { t: 'progress', id: 'p', v: 5, m: 20, n: '12' })
  assert.deepEqual(parseLive(JSON.stringify({ type: 'progress_state', data: { prompt_id: 'p', nodes: { a: { state: 'finished', value: 1, max: 1 }, b: { state: 'running', value: 3, max: 10, node_id: 'b' } } } })), { t: 'progress', id: 'p', v: 3, m: 10, n: 'b' })
  assert.deepEqual(parseLive(JSON.stringify({ type: 'executing', data: { node: null, prompt_id: 'p' } })), { t: 'done', id: 'p', ok: true })
  assert.equal(parseLive(JSON.stringify({ type: 'executing', data: { node: '5', prompt_id: 'p' } })), null)
  assert.deepEqual(parseLive(JSON.stringify({ type: 'execution_error', data: { prompt_id: 'p' } })), { t: 'done', id: 'p', ok: false })
  assert.equal(parseLive(JSON.stringify({ type: 'status', data: { status: {} } })), null)
  assert.equal(parseLive(new ArrayBuffer(8)), null)
  assert.equal(parseLive('не json'), null)
})

test('systemdUnit читает show и отдаёт причины; listenerPid — из ss', async () => {
  const calls: string[][] = []
  const exec = async (_c: string, args: string[]) => {
    calls.push(args)
    if (args.includes('show')) return { stdout: 'LoadState=loaded\nActiveState=failed\nMainPID=0\nResult=start-limit-hit\n', stderr: '' }
    if (args.includes('start')) throw Object.assign(new Error('x'), { stderr: 'Failed to start sepia-comfy.service: Unit not found.\n' })
    return { stdout: '', stderr: '' }
  }
  const u = systemdUnit('sepia-comfy.service', exec)
  assert.deepEqual(await u.show(), { installed: true, active: 'failed', mainPid: null, detail: 'start-limit-hit' })
  await assert.rejects(u.start(), /Unit not found/)
  assert.deepEqual(calls[0]!.slice(0, 2), ['--user', 'show'], 'только пользовательский менеджер')
  const missing = systemdUnit('x.service', async () => ({ stdout: 'LoadState=not-found\nActiveState=inactive\nMainPID=0\nResult=success\n', stderr: '' }))
  assert.equal((await missing.show()).installed, false)
  assert.equal(await listenerPid(8188, async () => ({ stdout: 'LISTEN 0 2048 127.0.0.1:8188 0.0.0.0:* users:(("python",pid=91067,fd=7))\n', stderr: '' })), 91067)
  assert.equal(await listenerPid(8188, async () => { throw new Error('нет ss') }), null)
})

// ——— правки после ревью ———

test('чужой ComfyUI держит порт, но не отвечает: не запускаем второй (external)', async () => {
  const r = rig()
  r.w.load = { demand: 2, busy: 0 }
  r.w.comfy.listenerPid = 777 // не наш PID, HTTP молчит
  const d = await r.step(); await flush()
  assert.equal(d.state, 'external')
  assert.match(d.reason, /запущен не нами и ещё не отвечает/)
  assert.equal(r.w.calls.start, 0)
})

test('чужой main.py ещё грузит ноды и порт не занял: не запускаем', async () => {
  const r = rig()
  r.w.load = { demand: 1, busy: 0 }
  ;(r.w.comfy as any).starterPids = [555]
  const d = await r.step(); await flush()
  assert.equal(d.state, 'external')
  assert.equal(r.w.calls.start, 0)
})

test('mainPyPids находит main.py с cwd ComfyUI в подделке /proc', async () => {
  const { mkdtemp, mkdir, writeFile, symlink } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { mainPyPids } = await import('../src/gate-io.ts')
  const proc = await mkdtemp(join(tmpdir(), 'proc-'))
  for (const [pid, cmd, cwd] of [['10', 'python\0main.py\0', '/c/ComfyUI'], ['11', 'python\0main.py\0', '/other'], ['12', 'bash\0', '/c/ComfyUI']] as const) {
    await mkdir(join(proc, pid)); await writeFile(join(proc, pid, 'cmdline'), cmd); await symlink(cwd, join(proc, pid, 'cwd'))
  }
  assert.deepEqual(await mainPyPids('/c/ComfyUI', proc), [10])
})

test('reset-failed — только по «Запустить» после неудачи и не чаще раза в 10 минут; автоповтор его не зовёт', async () => {
  const r = rig()
  r.w.startError = 'boom'
  r.w.load = { demand: 1, busy: 0 }
  await r.step(); await flush(); await r.step()
  await r.step(5 * MIN); await flush()
  assert.equal(r.w.calls.start, 2)
  assert.equal(r.w.calls.resetFailed, 0, 'автоповтор не сбрасывает start-limit')
  r.w.control = { desired: 'up', desiredAtMs: r.w.now + 1, holdUntilMs: null }
  await r.step(40_000); await flush()
  assert.equal(r.w.calls.resetFailed, 1)
  r.w.control = { desired: 'up', desiredAtMs: r.w.now + 1, holdUntilMs: null }
  await r.step(40_000); await flush()
  assert.equal(r.w.calls.resetFailed, 1, 'вторая кнопка в пределах 10 минут — без сброса')
})

test('«Запустить» сразу после неудачи не обходит бэкофф', async () => {
  const r = rig()
  r.w.startError = 'boom'
  r.w.load = { demand: 1, busy: 0 }
  await r.step(); await flush(); await r.step()
  const before = r.w.calls.start
  r.w.control = { desired: 'up', desiredAtMs: r.w.now + 1, holdUntilMs: null }
  await r.step(3000); await flush()
  assert.equal(r.w.calls.start, before)
})

test('desired up не снимает активную паузу', async () => {
  const r = rig()
  r.w.control = { desired: 'up', desiredAtMs: T0, holdUntilMs: T0 + 30 * MIN }
  const d = await r.step(); await flush()
  assert.equal(d.state, 'held')
  assert.equal(r.w.calls.start, 0)
})

test('в паузе и в простое не гасим, пока есть шаг submitting/submitted', async () => {
  const r = rig()
  r.bootOwned()
  r.w.control = { desired: 'hold', desiredAtMs: T0, holdUntilMs: T0 + 30 * MIN }
  r.w.load = { demand: 0, busy: 0, inflight: 1 } as any
  await r.step(); await flush()
  assert.equal(r.w.calls.stop, 0)
  r.w.control = { desired: 'auto', desiredAtMs: null, holdUntilMs: null }
  await r.step(30 * MIN); await flush()
  assert.equal(r.w.calls.stop, 0, 'простой тоже ждёт несобранные шаги')
  r.w.load = { demand: 0, busy: 0, inflight: 0 } as any
  await r.step(); await flush()
  assert.equal(r.w.calls.stop, 1)
})
