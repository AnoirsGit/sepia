// Шаг 9в: память одной карты (docs/steps/09v-gpu-memory.md).
// Картинка и голос на одной карте в 16 ГБ вместе не живут: после картинки свой ComfyUI держит модели, а голосу (прогону-
// команде) нужна свободная память. Здесь — голова gate (`decide`, чистая: часы, служба и ComfyUI — входы) и воркер,
// который берёт прогон по виду его исполнителя и сверяет `vramGb` со свободной памятью. Карту и настоящий ComfyUI тесты
// не трогают: память — подставной вывод nvidia-smi и строка `executors`, программа — подделка `fixtures/fake-command.ts`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decide, newMemory, type ComfyView, type Decision, type GateTimes, type Inputs, type Memory, type UnitInfo } from '../src/gate.ts'

const MIN = 60_000
const T0 = Date.parse('2026-12-11T12:00:00Z')
const TIMES: GateTimes = { freeAfterMs: 2 * MIN, stopAfterMs: 20 * MIN, recentMs: 10 * MIN, startTimeoutMs: 4 * MIN, retryMs: 5 * MIN }
const MAIN_PID = 4242

/** ComfyUI нашей службы: поднят, порт слушает её главный процесс, очередь пуста. Картинка закончилась в `finishedMs`. */
const ownIdle = (finishedMs: number | null): { unit: UnitInfo; comfy: ComfyView } => ({
  unit: { installed: true, active: 'active', mainPid: MAIN_PID, detail: '' },
  comfy: { up: true, vramUsedMb: 14_000, vramTotalMb: 16_000, running: [], pending: [], lastFinishedMs: finishedMs, listenerPid: MAIN_PID, foreignBusy: false },
})

/**
 * Обороты gate по чистой `decide`: каждые 3 секунды, память переходит из ответа в следующий вход — как в `tick`.
 * `world(now)` — что gate видит на этом обороте. Возвращает все решения по порядку.
 */
function turns(world: (now: number) => Omit<Inputs, 'now' | 'control'>, from: number, ms: number, m: Memory = newMemory(from)): { all: Decision[]; mem: Memory } {
  const all: Decision[] = []
  for (let now = from; now < from + ms; now += 3000) {
    const d = decide({ now, control: { desired: 'auto', desiredAtMs: null, holdUntilMs: null }, ...world(now) }, m, TIMES)
    all.push(d)
    m = d.next
  }
  return { all, mem: m }
}
const count = (ds: Decision[], a: string) => ds.filter((d) => d.actions.includes(a as never)).length

test('ШАГ 9в: «картинка → голос» не виснет — свой ComfyUI без работы выгружается на первом же обороте', () => {
  // Картинка только что закончилась: ComfyUI держит её модели. В очереди sepia один прогон — голос (команда), он первый.
  // До шага 9в gate считал его «работой для ComfyUI»: простой не начинался, /free не наступал никогда, а голос ждал памяти.
  const { all } = turns(() => ({ ...ownIdle(T0 - 5000), load: { demand: 1, busy: 0, inflight: 0, command: { demand: 1, head: true } } }), T0, 10 * MIN)
  assert.deepEqual(all[0]!.actions, ['free'], 'первый же оборот — выгрузить модели своего ComfyUI')
  assert.equal(all[0]!.state, 'ready')
  assert.equal(count(all, 'stop'), 0, 'гасить не за что: прошло меньше 20 минут простоя')
})
