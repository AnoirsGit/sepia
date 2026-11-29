import assert from 'node:assert/strict'
import { test } from 'node:test'
import { homedir } from 'node:os'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { testApp } from './helpers.ts'

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 7, 0, 0, 0, 5, 8, 6, 0, 0, 0])
const post = (app: Awaited<ReturnType<typeof testApp>>['app'], url: string, payload: object) => app.inject({ method: 'POST', url, payload })

test('OUTPUT_ROOT: по умолчанию внутри DATA_DIR, ~ раскрывается', () => {
  assert.equal(loadConfig({ DATA_DIR: '/d' }).outputRoot, '/d/outputs')
  assert.equal(loadConfig({ OUTPUT_ROOT: '~/sepia' }).outputRoot, join(homedir(), 'sepia'))
  assert.equal(loadConfig({ OUTPUT_ROOT: '/abs' }).outputRoot, '/abs')
})

async function appWithRoot() {
  const root = await mkdtemp(join(tmpdir(), 'sepia-out-'))
  await mkdir(join(root, 'клиент', 'баннеры', 'x', 'y'), { recursive: true })
  await mkdir(join(root, '.скрытая'))
  await mkdir(join(root, 'b'))
  await writeFile(join(root, 'клиент', 'баннеры', 'cat__upscale.png'), png)
  return { root, ...(await testApp({ OUTPUT_ROOT: root })) }
}

test('/outputs/dirs: папки до глубины 3, без скрытых; под /api тоже', async () => {
  const { app, root } = await appWithRoot()
  const res = (await app.inject({ url: '/outputs/dirs' })).json()
  assert.equal(res.root, root)
  assert.deepEqual(res.dirs, ['клиент', 'клиент/баннеры', 'клиент/баннеры/x', 'b'])
  assert.deepEqual((await app.inject({ url: '/api/outputs/dirs' })).json().dirs, res.dirs)
  const home = await testApp({ OUTPUT_ROOT: '~/sepia-нет-такой' })
  assert.equal((await home.app.inject({ url: '/outputs/dirs' })).json().root, '~/sepia-нет-такой')
  assert.deepEqual((await home.app.inject({ url: '/outputs/dirs' })).json().dirs, [])
})

test('/files/outputs/*: вложенные пути с кириллицей и Range, обходы — 404', async () => {
  const { app } = await appWithRoot()
  const url = '/files/outputs/' + encodeURI('клиент/баннеры/cat__upscale.png')
  const ok = await app.inject({ url })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['content-type'], 'image/png')
  const part = await app.inject({ url, headers: { range: 'bytes=0-3' } })
  assert.equal(part.statusCode, 206)
  assert.equal(part.rawPayload.length, 4)
  for (const bad of ['/files/outputs/..%2F..%2Fetc%2Fpasswd', '/files/outputs/клиент/../../x', '/files/outputs/%2Fetc%2Fpasswd', '/files/outputs/.скрытая/x', '/files/outputs/клиент/%5C..%5Cx', '/files/outputs/клиент']) {
    assert.equal((await app.inject({ url: bad })).statusCode, 404, bad)
  }
})

test('/outputs/plan: нумерация против настоящих файлов, исходные имена из загрузки, ничего не создаёт', async () => {
  const { app, root } = await appWithRoot()
  const up = (await app.inject({ method: 'POST', url: '/uploads?name=' + encodeURIComponent('cat.png'), headers: { 'content-type': 'image/png' }, payload: png })).json()[0]
  const req = { pipelineId: 'upscale', params: {}, items: [up.name, up.name], save: { dir: 'клиент/баннеры', pattern: '{name}__{pipeline}' } }
  const res = await post(app, '/outputs/plan', req)
  assert.equal(res.statusCode, 200)
  const plan = res.json()
  assert.deepEqual(plan.files.map((f: { path: string }) => f.path), ['клиент/баннеры/cat__upscale-2.png', 'клиент/баннеры/cat__upscale-3.png'])
  assert.equal(plan.warnings.length, 2)
  assert.equal(plan.root, root)
  assert.deepEqual((await app.inject({ url: '/outputs/dirs' })).json().dirs, ['клиент', 'клиент/баннеры', 'клиент/баннеры/x', 'b']) // папки не добавились
  // vary: имя по умолчанию с моделью
  const v = (await post(app, '/api/outputs/plan', { pipelineId: 'upscale', params: {}, items: [up.name], vary: { param: 'model', values: ['4xLSDIR.pth', 'RealESRGAN_x4plus.pth'] } })).json()
  assert.deepEqual(v.files.map((f: { path: string }) => f.path), ['cat__4xLSDIR.png', 'cat__RealESRGAN_x4plus.png'])
  assert.deepEqual(v.warnings, [])
})

test('/outputs/plan и /quote отвергают плохой save; хэш зависит от save', async () => {
  const { app } = await appWithRoot()
  const body = { pipelineId: 'upscale', params: { image: 'a.png' } }
  for (const save of [{ dir: '../x' }, { dir: '/etc' }, { pattern: '{нет}' }, { pattern: 'a/b' }, { dir: 'a/b/c/d/e/f/g' }, 'строка']) {
    for (const url of ['/quote', '/outputs/plan']) {
      const res = await post(app, url, { ...body, save })
      assert.equal(res.statusCode, 400, `${url} ${JSON.stringify(save)}`)
      assert.equal(res.json().error, 'bad_params')
    }
  }
  const plain = (await post(app, '/quote', body)).json().paramsHash
  const saved = (await post(app, '/quote', { ...body, save: { dir: 'клиент' } })).json().paramsHash
  assert.notEqual(plain, saved)
  assert.equal((await post(app, '/outputs/plan', { pipelineId: 'нет', params: {} })).statusCode, 404)
})

test('/results — заглушка этапа 1б; ApiError.stage — число, поэтому stage 1 и «1б» в тексте', async () => {
  const { app } = await appWithRoot()
  const res = await app.inject({ url: '/results?item=a.png' })
  assert.equal(res.statusCode, 501)
  assert.equal(res.json().stage, 1)
  assert.match(res.json().message, /1б/)
  assert.equal((await app.inject({ url: '/api/results' })).statusCode, 501)
})
