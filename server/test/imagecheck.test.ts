// Шаг 6б, находка 2: обрезанный PNG и PNG с битой контрольной суммой ComfyUI принимал и «считал» (05.12). Теперь такой
// файл не доходит до очереди: 400 при загрузке (и в zip) и отказ на входах `fs:`.
import assert from 'node:assert/strict'
import { mkdtemp, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { checkImageBytes, checkImageFile } from '../src/imagecheck.ts'
import { expandFsItems, FsItemError } from '../src/fsitems.ts'
import { testApp, wholePng } from './helpers.ts'

/** JPEG-скелет: SOI, EXIF с чужим FFD9 внутри, SOS и «сжатые» данные с набивкой FF00, конец FFD9. */
function makeJpeg(tail = Buffer.alloc(0)): Buffer {
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 6]), Buffer.from([0xff, 0xd8, 0xff, 0xd9])]) // длина 6 = 2 + 4 байта: внутри свой SOI и FFD9, как у EXIF-превью
  const sos = Buffer.from([0xff, 0xda, 0, 4, 1, 2])
  const data = Buffer.concat([Buffer.alloc(3000, 0x11), Buffer.from([0xff, 0x00]), Buffer.alloc(3000, 0x22), Buffer.from([0xff, 0xd0]), Buffer.alloc(3000, 0x33)])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, sos, data, Buffer.from([0xff, 0xd9]), tail])
}
function makeWebp(): Buffer {
  const body = Buffer.concat([Buffer.from('WEBP'), Buffer.from('VP8L'), Buffer.from([4, 0, 0, 0]), Buffer.from([0x2f, 0, 0, 0])])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

test('PNG: целый проходит, обрезанный и с битым CRC — нет, и называется причина', async () => {
  const ok = wholePng()
  assert.equal(await checkImageBytes(ok), null)
  assert.match((await checkImageBytes(ok.subarray(0, Math.floor(ok.length / 3))))!, /PNG оборван/)
  assert.match((await checkImageBytes(ok.subarray(0, ok.length - 12)))!, /нет блока IEND/, 'без IEND — обрыв, даже если все блоки целы')
  const bad = Buffer.from(ok)
  bad[100] ^= 0xff // байт внутри IDAT
  assert.match((await checkImageBytes(bad))!, /не сходится контрольная сумма/)
})

test('JPEG: цел с хвостом после FFD9 — проходит; обрезанный (даже при FFD9 в EXIF) и без FFD8 — нет', async () => {
  const ok = makeJpeg()
  assert.equal(await checkImageBytes(ok), null)
  assert.equal(await checkImageBytes(makeJpeg(Buffer.from('MPF-хвост камеры'))), null, 'байты после FFD9 допускаются')
  assert.match((await checkImageBytes(ok.subarray(0, ok.length - 2)))!, /JPEG оборван/)
  assert.match((await checkImageBytes(ok.subarray(0, 4000)))!, /JPEG оборван/, 'обрезан посреди данных, а FFD9 в EXIF уже был')
  assert.match((await checkImageBytes(Buffer.concat([Buffer.from([0, 0]), ok.subarray(2)])))!, /не похоже/)
})

test('WebP: размер из заголовка сходится с файлом — проходит; обрезанный и дописанный — нет', async () => {
  const ok = makeWebp()
  assert.equal(await checkImageBytes(ok), null)
  assert.match((await checkImageBytes(ok.subarray(0, ok.length - 3)))!, /WebP: по заголовку/)
  assert.match((await checkImageBytes(Buffer.concat([ok, Buffer.from('xx')])))!, /WebP: по заголовку/)
})

test('POST /uploads: битая картинка — 400 bad_params «файл обрезан или повреждён», целая — 200', async () => {
  const { app, dataDir } = await testApp()
  const ok = wholePng()
  const send = (name: string, payload: Buffer) => app.inject({ method: 'POST', url: `/uploads?name=${encodeURIComponent(name)}`, payload })
  assert.equal((await send('a.png', ok)).statusCode, 200)
  for (const [name, payload] of [['cut.png', ok.subarray(0, 100)], ['crc.png', Buffer.concat([ok.subarray(0, 90), Buffer.from([0xee]), ok.subarray(91)])]] as const) {
    const res = await send(name, payload)
    assert.equal(res.statusCode, 400)
    assert.equal(res.json().error, 'bad_params')
    assert.match(res.json().message, /файл обрезан или повреждён/)
  }
  const { readdir } = await import('node:fs/promises')
  assert.equal((await readdir(join(dataDir, 'uploads'))).length, 1, 'битые на диск не попали')
})

test('POST /uploads: zip с одной битой картинкой — отказ целиком, ничего не записано', async () => {
  const { app, dataDir } = await testApp()
  const ok = wholePng()
  const zip = zipSync({ 'a.png': ok, 'dir/b.png': ok.subarray(0, 80) })
  const res = await app.inject({ method: 'POST', url: '/uploads?name=pack.zip', payload: Buffer.from(zip) })
  assert.equal(res.statusCode, 400)
  assert.match(res.json().message, /dir\/b\.png.*файл обрезан или повреждён/)
  const { readdir } = await import('node:fs/promises')
  assert.deepEqual(await readdir(join(dataDir, 'uploads')).catch(() => []), [])
})

test('fs: вход — целый проходит, обрезанный и с битым CRC отказ (то же в /quote и /runs: они зовут expandFsItems)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-img-'))
  const ok = wholePng(300, 300)
  await writeFile(join(dir, 'ok.png'), ok)
  await writeFile(join(dir, 'cut.png'), ok.subarray(0, Math.floor(ok.length / 3)))
  const crc = Buffer.from(ok); crc[200] ^= 0xff
  await writeFile(join(dir, 'crc.png'), crc)
  const roots = [{ id: 'src', label: 'src', path: dir, mode: 'ro' as const }]
  assert.deepEqual((await expandFsItems(roots, ['fs:src/ok.png'])).items, ['fs:src/ok.png'])
  for (const f of ['cut.png', 'crc.png']) {
    await assert.rejects(expandFsItems(roots, [`fs:src/${f}`]), (e: Error) => e instanceof FsItemError && /файл обрезан или повреждён/.test(e.message))
  }
  // кэш по пути+размеру+времени: файл дописали до целого — проверяется заново
  await writeFile(join(dir, 'cut.png'), ok)
  assert.deepEqual((await expandFsItems(roots, ['fs:src/cut.png'])).items, ['fs:src/cut.png'])
  // и сам файловый вариант на обрезанном «на диске» файле
  await truncate(join(dir, 'ok.png'), 50)
  assert.match((await checkImageFile(join(dir, 'ok.png'), 50, Date.now()))!, /PNG оборван/)
})
