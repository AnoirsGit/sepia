import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageSize } from '../src/imagesize.ts'

const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const u16be = (n: number) => [(n >> 8) & 255, n & 255]
const u16le = (n: number) => [n & 255, (n >> 8) & 255]
const u24le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255]
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

test('PNG: ширина и высота из IHDR', () => {
  const b = Uint8Array.from([0x89, ...ascii('PNG'), 13, 10, 26, 10, ...u32be(13), ...ascii('IHDR'), ...u32be(768), ...u32be(512), 8, 6, 0, 0, 0])
  assert.deepEqual(imageSize(b), { width: 768, height: 512 })
})

test('JPEG: размер из SOF0, после пропуска чужого блока', () => {
  const app0 = [0xff, 0xe0, ...u16be(6), 1, 2, 3, 4] // блок длиной 6 (вместе с самой длиной)
  const sof = [0xff, 0xc0, ...u16be(11), 8, ...u16be(300), ...u16be(400), 3, 0, 0, 0]
  assert.deepEqual(imageSize(Uint8Array.from([0xff, 0xd8, ...app0, ...sof])), { width: 400, height: 300 })
})

test('WebP: все три вида — VP8X, VP8L, VP8', () => {
  const riff = (chunk: number[]) => [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'), ...chunk]
  const x = riff([...ascii('VP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...u24le(639), ...u24le(479)])
  assert.deepEqual(imageSize(Uint8Array.from(x)), { width: 640, height: 480 })
  const bits = (99 | (49 << 14)) >>> 0 // ширина 100, высота 50
  const l = riff([...ascii('VP8L'), 5, 0, 0, 0, 0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255, 0, 0])
  assert.deepEqual(imageSize(Uint8Array.from(l)), { width: 100, height: 50 })
  const lossy = riff([...ascii('VP8 '), 10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, ...u16le(320), ...u16le(200)])
  assert.deepEqual(imageSize(Uint8Array.from(lossy)), { width: 320, height: 200 })
})

test('мусор и обрезанные файлы — null, а не ошибка', () => {
  assert.equal(imageSize(Uint8Array.from([1, 2, 3])), null)
  assert.equal(imageSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null)
  assert.equal(imageSize(new Uint8Array(0)), null)
})
