import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { testApp } from './helpers.ts'

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

test('одна картинка — один Upload, и файл отдаётся обратно', async () => {
  const { app, dataDir } = await testApp()
  const res = await app.inject({ method: 'POST', url: '/uploads?name=' + encodeURIComponent('мой кот.png'), headers: { 'content-type': 'image/png' }, payload: Buffer.from(png) })
  assert.equal(res.statusCode, 200)
  const [u] = res.json()
  assert.equal(res.json().length, 1)
  assert.equal(u.original, 'мой кот.png')
  assert.match(u.name, /^[0-9a-f-]+\.png$/)
  assert.equal(u.bytes, png.length)
  assert.equal((await readdir(join(dataDir, 'uploads'))).length, 1)
  const back = await app.inject({ method: 'GET', url: u.url })
  assert.equal(back.statusCode, 200)
  assert.equal(back.headers['content-type'], 'image/png')
  assert.deepEqual(back.rawPayload, Buffer.from(png))
})

test('zip: три картинки, текст и ../evil.png — на диске ровно три безопасных файла', async () => {
  const { app, dataDir } = await testApp()
  const zip = zipSync({
    'a.png': png,
    'dir/b.jpg': png,
    'c.webp': png,
    'readme.txt': strToU8('привет'),
    '../evil.png': png,
  })
  const res = await app.inject({ method: 'POST', url: '/uploads?name=pack.zip', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().length, 3)
  const files = await readdir(join(dataDir, 'uploads'))
  assert.equal(files.length, 3)
  for (const f of files) assert.match(f, /^[0-9a-f-]+\.(png|jpg|webp)$/)
  assert.ok(!res.json().some((u: { original: string }) => u.original.includes('evil')))
})

test('zip без картинок и чужой тип файла — bad_params по-русски', async () => {
  const { app } = await testApp()
  const empty = await app.inject({ method: 'POST', url: '/uploads?name=x.zip', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zipSync({ 'a.txt': strToU8('x') })) })
  assert.equal(empty.statusCode, 400)
  assert.equal(empty.json().error, 'bad_params')
  assert.match(empty.json().message, /нет картинок/)
  const exe = await app.inject({ method: 'POST', url: '/uploads?name=x.exe', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('MZ') })
  assert.equal(exe.statusCode, 400)
  const noName = await app.inject({ method: 'POST', url: '/uploads', headers: { 'content-type': 'image/png' }, payload: Buffer.from(png) })
  assert.equal(noName.statusCode, 400)
})

test('файлы: выйти из папки нельзя, несуществующий — not_found', async () => {
  const { app } = await testApp()
  for (const url of ['/files/uploads/..%2F..%2Fetc%2Fpasswd', '/files/outputs/nope.png', '/files/uploads/.hidden']) {
    const res = await app.inject({ method: 'GET', url })
    assert.equal(res.statusCode, 404, url)
    assert.equal(res.json().error, 'not_found')
  }
})
