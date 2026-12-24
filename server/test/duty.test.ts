// Регулятор карты (шаг 9д): карта занята не больше заданной доли времени, отдых общий на машину — через файл.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, chmod, readdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cooldownUntil, coolFor, readDuty, restAfter, restMs, type DutyFiles } from '../src/duty.ts'

const at = await mkdtemp(join(tmpdir(), 'sepia-duty-'))
/** Подставной nvidia-smi: отдаёт температуры по очереди, последнюю повторяет. */
async function smi(name: string, temps: number[]): Promise<string> {
  const f = join(at, name)
  await writeFile(`${f}.list`, temps.join('\n') + '\n')
  await writeFile(f, `#!/bin/sh\nhead -n1 "${f}.list"\n[ $(wc -l < "${f}.list") -gt 1 ] && sed -i 1d "${f}.list"\nexit 0\n`)
  await chmod(f, 0o755)
  return f
}
const files = (over: Partial<DutyFiles> = {}): DutyFiles => ({ settings: join(at, 'нет.env'), cooldown: join(at, 'cooldown'), smi: join(at, 'нет-smi'), ...over })

test('настройка: файла нет — 80/75; кривое значение — тоже; читается заново при каждом заходе', async () => {
  const f = join(at, 'gpu.env')
  assert.deepEqual(readDuty(f), { duty: 80, tempMax: 75 })
  await writeFile(f, '# карта\nGPU_DUTY=50\nexport GPU_TEMP_MAX="70"\n')
  assert.deepEqual(readDuty(f), { duty: 50, tempMax: 70 })
  await writeFile(f, 'GPU_DUTY=0\nGPU_TEMP_MAX=жарко\n')
  assert.deepEqual(readDuty(f), { duty: 80, tempMax: 75 })
})

test('отдых: t·(100−D)/D; при 100 % отдыха нет', () => {
  assert.equal(restMs(40, 80), 10_000)
  assert.equal(restMs(10, 50), 10_000)
  assert.equal(restMs(40, 100), 0)
})

test('файл отдыха: epoch в секундах с дробью, остаётся большее, временных файлов нет; мусор не держит карту', async () => {
  const f = files()
  const now = 1_800_000_000_000
  restAfter(f, 40, now)
  assert.equal(Number(readFileSync(f.cooldown, 'utf8')), 1_800_000_010)
  restAfter(f, 4, now) // отдых короче уже записанного — прежний остаётся
  assert.equal(cooldownUntil(f.cooldown), now + 10_000)
  await writeFile(f.cooldown, '1800000020.250\n') // так пишет и чужая программа
  assert.equal(cooldownUntil(f.cooldown), now + 20_250)
  await writeFile(f.cooldown, 'чепуха')
  assert.equal(cooldownUntil(f.cooldown), 0)
  assert.deepEqual((await readdir(at)).filter((n) => n.startsWith('cooldown') && n !== 'cooldown'), [])
})

test('перед стартом ждём отдых, потом остывание до «предел − 5»; nvidia-smi молчит — не ждём', async () => {
  const f = files({ cooldown: join(at, 'c2'), smi: await smi('smi1', [80, 73, 70]) })
  await writeFile(f.cooldown, String((Date.now() + 400) / 1000))
  const reasons: string[] = []
  const t0 = Date.now()
  const paused = await coolFor(f, { halt: () => false, waiting: (r) => { reasons.push(r) }, pollMs: 20 })
  assert.ok(Date.now() - t0 >= 380)
  assert.ok(paused >= 0.38 && paused < 3)
  assert.match(reasons[0]!, /отдыхает/)
  assert.match(reasons[1]!, /80 °C.*70/)
  assert.equal(await coolFor(files({ cooldown: join(at, 'c3') }), { halt: () => false }), 0)
  assert.equal(await coolFor(files({ cooldown: join(at, 'c3'), smi: await smi('smi2', [73]) }), { halt: () => false }), 0, 'ниже предела — сразу')
})

test('«halt» прерывает паузу сразу', async () => {
  const f = files({ cooldown: join(at, 'c4') })
  await writeFile(f.cooldown, String(Date.now() / 1000 + 60))
  const t0 = Date.now()
  await coolFor(f, { halt: () => Date.now() - t0 > 100, pollMs: 20 })
  assert.ok(Date.now() - t0 < 2000)
})
