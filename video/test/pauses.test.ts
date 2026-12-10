// Паузы как в lantern (tts/synth.py, voice.pause): края фразы до речи, паузы внутри фразы и между фразами заново.
// Сигналы синтетические: тон 200 Гц — «речь», нули — тишина. Длины сверяются с допуском в одно окно огибающей.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { joinWithPauses, PAUSE_DEFAULTS, shapeInner, trimEdges } from '../src/voice/pauses.ts'
import { encodeWav, readWav } from '../src/voice/wav.ts'

const RATE = 24000
const tone = (s: number) => Float32Array.from({ length: Math.round(s * RATE) }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / RATE))
const quiet = (s: number) => new Float32Array(Math.round(s * RATE))
const cat = (...xs: Float32Array[]) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0))
  let at = 0
  for (const x of xs) out.set(x, (at += x.length) - x.length)
  return out
}
const seconds = (x: Float32Array) => x.length / RATE
const near = (got: number, want: number, tol = 0.03) => assert.ok(Math.abs(got - want) <= tol, `${got.toFixed(3)} ≠ ${want} ± ${tol}`)

test('края фразы: тишина до речи и после неё срезана, остаётся запас 0,02 с спереди и 0,1 с сзади, края — в ноль', () => {
  const out = trimEdges(cat(quiet(0.4), tone(1), quiet(0.5)), RATE)
  near(seconds(out), 1 + 0.02 + 0.1)
  assert.equal(out[0], 0)
  assert.equal(out.at(-1), 0)
  // Чистая тишина — как есть: резать не по чему.
  assert.equal(seconds(trimEdges(quiet(0.3), RATE)), 0.3)
})

test('паузы внутри фразы: на запятой — не короче comma, без знака — не длиннее 0,8 × sentence', () => {
  // Провал 0,15 с на запятой растягивается до 0,2 (по огибающей; на слух — 0,2 плюс полокна).
  const comma = shapeInner(cat(tone(0.5), quiet(0.15), tone(0.5)), RATE, 'Раз, два.', PAUSE_DEFAULTS)
  near(seconds(comma), 1 + 0.2)
  // Провал 0,9 с там, где знака нет, сжимается до 0,52: пауза посреди фразы не длиннее паузы между фразами.
  const long = shapeInner(cat(tone(0.5), quiet(0.9), tone(0.5)), RATE, 'Раз два.', PAUSE_DEFAULTS)
  near(seconds(long), 1 + 0.8 * 0.65)
  // Короткие провалы (смычки согласных) не трогаются.
  assert.equal(seconds(shapeInner(cat(tone(0.5), quiet(0.08), tone(0.5)), RATE, 'Раз, два.', PAUSE_DEFAULTS)), 1.08)
})

test('реплика из фраз: 0,05 с в начале, после предложения — sentence, после куска по запятой — comma, в конце — scene', () => {
  const phrase = (s: number) => cat(quiet(0.3), tone(s), quiet(0.2))
  const out = joinWithPauses([phrase(1), phrase(1), phrase(1)], ['Первое.', 'Второе, длинное,', 'третье.'], RATE, PAUSE_DEFAULTS)
  // Три фразы по 1 + 0,12 запаса, между ними 0,65 и 0,2, в начале 0,05, в конце 0,3.
  near(seconds(out), 0.05 + 3 * 1.12 + 0.65 + 0.2 + 0.3, 0.05)
  const custom = joinWithPauses([phrase(1), phrase(1)], ['Раз.', 'Два.'], RATE, { ...PAUSE_DEFAULTS, sentence: 1, scene: 0 })
  near(seconds(custom), 0.05 + 2 * 1.12 + 1, 0.05)
})

test('WAV: 16 бит и float32 читаются в отсчёты от −1 до 1; запись — 16 бит моно', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-pauses-'))
  const x = cat(quiet(0.1), tone(0.2))
  await writeFile(join(dir, 'a.wav'), encodeWav(x, RATE))
  const back = await readWav(join(dir, 'a.wav'))
  assert.equal(back.rate, RATE)
  assert.equal(back.samples.length, x.length)
  assert.ok(back.samples.every((v, i) => Math.abs(v - x[i]!) < 1e-4))

  // float32 (формат 3), как пишет часть Python-библиотек.
  const data = Buffer.from(Float32Array.of(0.5, -0.25).buffer)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8, 'latin1')
  head.writeUInt32LE(16, 16); head.writeUInt16LE(3, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(RATE, 24)
  head.writeUInt32LE(RATE * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(32, 34); head.write('data', 36, 'latin1')
  head.writeUInt32LE(data.length, 40)
  await writeFile(join(dir, 'f.wav'), Buffer.concat([head, data]))
  assert.deepEqual([...(await readWav(join(dir, 'f.wav'))).samples], [0.5, -0.25])
})
