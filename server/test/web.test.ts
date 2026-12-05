import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { listenAll } from '../src/listen.ts'
import { buildApp } from '../src/app.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines, testApp } from './helpers.ts'

async function withDist() {
  const dist = await mkdtemp(join(tmpdir(), 'sepia-dist-'))
  await mkdir(join(dist, 'assets'))
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>sepia</title>')
  await writeFile(join(dist, 'assets', 'app.js'), 'console.log(1)')
  return testApp({ WEB_DIST: dist })
}

test('есть web/dist: корень и неизвестные пути отдают интерфейс, API остаётся JSON', async () => {
  const { app } = await withDist()
  const root = await app.inject({ url: '/' })
  assert.equal(root.statusCode, 200)
  assert.match(root.headers['content-type'] as string, /text\/html/)
  assert.match(root.body, /<title>sepia/)
  assert.match((await app.inject({ url: '/runs/abc' })).headers['content-type'] as string, /application\/json/) // без Accept: html — это API
  assert.match((await app.inject({ url: '/runs/abc', headers: { accept: 'text/html' } })).body, /<title>sepia/) // переход браузера
  assert.match((await app.inject({ url: '/pipelines', headers: { accept: 'text/html,*/*' } })).body, /<title>sepia/)
  assert.match((await app.inject({ url: '/somewhere' })).body, /<title>sepia/) // запасной путь на index.html
  assert.match((await app.inject({ url: '/journal', headers: { accept: 'text/html' } })).body, /<title>sepia/) // страница «Журнал», хотя /journal — ещё и API
  const js = await app.inject({ url: '/assets/app.js' })
  assert.match(js.headers['content-type'] as string, /javascript/)
  assert.equal(js.body, 'console.log(1)')
  assert.equal((await app.inject({ url: '/api/health' })).json().ok, true)
  const apiMiss = await app.inject({ url: '/api/nowhere', headers: { accept: 'text/html' } })
  assert.equal(apiMiss.statusCode, 404)
  assert.equal(apiMiss.json().error, 'not_found')
  assert.equal((await app.inject({ url: '/files/uploads/nope.png' })).json().error, 'not_found')
  assert.equal((await app.inject({ url: '/..%2F..%2Fetc%2Fpasswd' })).statusCode, 200) // не файл вне dist, а index.html
})

test('нет web/dist: только API, неизвестный адрес — not_found; /api/* работает', async () => {
  const { app } = await testApp({ WEB_DIST: '/нет/такой/папки' })
  assert.equal((await app.inject({ url: '/' })).statusCode, 404)
  assert.equal((await app.inject({ url: '/api/health' })).json().ok, true)
  assert.equal((await app.inject({ url: '/api/runs/abc/approve', method: 'POST', payload: { paramsHash: 'x' } })).json().error, 'not_ready') // /api/* — это API, даже без собранного интерфейса
})

test('HOST списком: рабочий адрес поднялся, недоступный пропущен с сообщением', async () => {
  const config = loadConfig({ HOST: '127.0.0.1, 203.0.113.9', PIPELINES_DIR: repoPipelines, SEPIA_ALLOWED_HOSTS: '127.0.0.1' })
  assert.deepEqual(config.hosts, ['127.0.0.1', '203.0.113.9'])
  const app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
  const logs: string[] = []
  const servers = await listenAll(app, config.hosts, 0, (s) => logs.push(s))
  try {
    assert.equal(servers.length, 1)
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /203\.0\.113\.9 не поднялся, пропускаю/)
    const port = (servers[0]!.address() as { port: number }).port
    assert.equal(((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { ok: boolean }).ok, true)
  } finally {
    for (const s of servers) s.close()
    await app.close()
  }
})
