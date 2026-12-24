// Регулятор карты (шаг 9д): карта занята не больше заданной доли времени, отдых общий на машину — через файл.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, chmod, readdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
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
  for (const bad of ['GPU_DUTY=0\nGPU_TEMP_MAX=жарко\n', 'GPU_DUTY=101\nGPU_TEMP_MAX=49\n', 'GPU_DUTY=70.5\nGPU_TEMP_MAX=101\n']) {
    await writeFile(f, bad)
    assert.deepEqual(readDuty(f), { duty: 80, tempMax: 75 }, bad)
  }
})

test('отдых: t·(100−D)/D; при 100 % отдыха нет', () => {
  assert.equal(restMs(40, 80), 10_000)
  assert.equal(restMs(10, 50), 10_000)
  assert.equal(restMs(40, 100), 0)
})

test('файл отдыха: epoch в секундах с дробью, остаётся большее, временных файлов нет; мусор не держит карту', async () => {
  const f = files()
  const now = Math.floor(Date.now() / 1000) * 1000
  restAfter(f, 40, now)
  assert.equal(Number(readFileSync(f.cooldown, 'utf8')), now / 1000 + 10)
  restAfter(f, 4, now) // отдых короче уже записанного — прежний остаётся
  assert.equal(cooldownUntil(f.cooldown), now + 10_000)
  await writeFile(f.cooldown, `${now / 1000 + 20}.250\n`) // так пишет и чужая программа
  assert.equal(cooldownUntil(f.cooldown), now + 20_250)
  await writeFile(f.cooldown, `${now / 1000 + 90_000}`)
  assert.equal(cooldownUntil(f.cooldown, now), 0, 'дальше суток — испорченный файл')
  await writeFile(f.cooldown, 'чепуха')
  assert.equal(cooldownUntil(f.cooldown), 0)
  assert.deepEqual((await readdir(at)).filter((n) => n.startsWith('cooldown') && n !== 'cooldown' && n !== 'cooldown.lock'), [])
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

test('одновременные записи: остаётся самый поздний срок', async () => {
  const f = files({ cooldown: join(at, 'c5') })
  const code = `import { restAfter } from ${JSON.stringify(new URL('../src/duty.ts', import.meta.url).href)}; restAfter(${JSON.stringify(f)}, Number(process.argv[1]), ${Date.now()})`
  await Promise.all([4, 400, 40, 8, 200, 80].map((s) => new Promise((r) => spawn(process.execPath, ['--input-type=module', '-e', code, String(s)], { stdio: 'inherit' }).once('exit', r))))
  assert.ok(cooldownUntil(f.cooldown) - Date.now() > 80_000, 'срок после 400 с работы не затёрт')
})

test('GPU_DUTY=100 выключает регулятор целиком: ни чужого отдыха, ни температуры', async () => {
  const f = files({ cooldown: join(at, 'c6'), settings: join(at, 'off.env'), smi: await smi('smi3', [99]) })
  await writeFile(f.settings, 'GPU_DUTY=100\n')
  await writeFile(f.cooldown, String(Date.now() / 1000 + 60))
  assert.equal(await coolFor(f, { halt: () => false }), 0)
})

test('«halt» прерывает паузу сразу', async () => {
  const f = files({ cooldown: join(at, 'c4') })
  await writeFile(f.cooldown, String(Date.now() / 1000 + 60))
  const t0 = Date.now()
  await coolFor(f, { halt: () => Date.now() - t0 > 100, pollMs: 20 })
  assert.ok(Date.now() - t0 < 2000)
})

test('настройка читается так же, как её читают программы мимо очереди: пробелы вокруг «=» и кавычки можно, число — только цифрами', async () => {
  const f = join(at, 'same.env')
  for (const [text, duty] of [['GPU_DUTY = 100\n', 100], ['  GPU_DUTY= "60" # тише\n', 60], ['GPU_DUTY=1e2\n', 80], ['GPU_DUTY=0x32\n', 80], ['GPU_DUTY=\nGPU_TEMP_MAX=60\n', 80]] as const) {
    await writeFile(f, text)
    assert.equal(readDuty(f).duty, duty, text)
  }
})

test('владелец поставил 100 %, пока карта отдыхала или остывала, — ждать больше нечего', async () => {
  const off = async (f: DutyFiles) => {
    await writeFile(f.settings, 'GPU_DUTY=80\n')
    const t0 = Date.now()
    setTimeout(() => { void writeFile(f.settings, 'GPU_DUTY=100\n') }, 150)
    await coolFor(f, { halt: () => Date.now() - t0 > 3000, pollMs: 20 })
    return Date.now() - t0
  }
  const rest = files({ cooldown: join(at, 'c7'), settings: join(at, 'mid.env') })
  await writeFile(rest.cooldown, String(Date.now() / 1000 + 60))
  assert.ok(await off(rest) < 1500, 'отдых')
  assert.ok(await off(files({ cooldown: join(at, 'c8'), settings: join(at, 'mid.env'), smi: await smi('smi4', [99]) })) < 1500, 'температура')
})
