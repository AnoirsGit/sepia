import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { probeVideo } from '../src/probe.ts'
import { parseRange } from '../src/files.ts'
import { storeUpload } from '../src/uploads.ts'
import { testApp } from './helpers.ts'

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()

async function makeClip(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-clip-'))
  const path = join(dir, 'clip.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=1', '-pix_fmt', 'yuv420p', path])
  return path
}

test('parseRange: три вида и выход за файл', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=5-500', 100), { start: 5, end: 99 })
  assert.equal(parseRange('bytes=100-', 100), 'bad')
  assert.equal(parseRange('lines=1-2', 100), 'bad')
})

test('probeVideo: нет ffprobe или не видео — пустые значения, не ошибка', async () => {
  assert.deepEqual(await probeVideo('/nope', 'ffprobe-которого-нет'), { width: null, height: null, seconds: null })
  assert.deepEqual(await probeVideo('/etc/hostname'), { width: null, height: null, seconds: null })
})

test('видео: загрузка потоком, размеры из ffprobe, Range даёт 206', { skip: !hasFfmpeg }, async () => {
  const { app, dataDir } = await testApp()
  const clip = await readFile(await makeClip())
  const res = await app.inject({ method: 'POST', url: '/uploads?name=clip.mp4', headers: { 'content-type': 'video/mp4' }, payload: clip })
  assert.equal(res.statusCode, 200)
  const [u] = res.json()
  assert.equal(u.kind, 'video')
  assert.equal(u.width, 64)
  assert.equal(u.height, 48)
  assert.ok(Math.abs(u.seconds - 1) < 0.2)
  assert.equal(u.bytes, clip.length)

  const part = await app.inject({ url: u.url, headers: { range: 'bytes=0-99' } })
  assert.equal(part.statusCode, 206)
  assert.equal(part.headers['content-range'], `bytes 0-99/${clip.length}`)
  assert.equal(part.headers['accept-ranges'], 'bytes')
  assert.equal(part.headers['content-type'], 'video/mp4')
  assert.equal(part.rawPayload.length, 100)
  assert.deepEqual(part.rawPayload, clip.subarray(0, 100))
  assert.equal((await app.inject({ url: u.url, headers: { range: `bytes=${clip.length}-` } })).statusCode, 416)
  assert.equal((await app.inject({ url: '/api' + u.url })).statusCode, 200)
  assert.equal((await readdir(`${dataDir}/uploads`)).length, 1)
})

test('оборванная загрузка видео не оставляет файл', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-abort-'))
  const broken = new Readable({
    read() {
      this.push(Buffer.alloc(1000))
      this.destroy(new Error('клиент ушёл'))
    },
  })
  await assert.rejects(storeUpload(dataDir, 'a.mp4', broken), /оборвалась/)
  assert.deepEqual(await readdir(`${dataDir}/uploads`), [])
})

test('картинка в загрузке получает размер из заголовка', async () => {
  const { app } = await testApp()
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 7, 0, 0, 0, 5, 8, 6, 0, 0, 0])
  const [u] = (await app.inject({ method: 'POST', url: '/uploads?name=a.png', headers: { 'content-type': 'image/png' }, payload: Buffer.from(png) })).json()
  assert.deepEqual({ kind: u.kind, width: u.width, height: u.height, seconds: u.seconds, bytes: u.bytes }, { kind: 'image', width: 7, height: 5, seconds: null, bytes: png.length })
})
