// Заголовок Host: защита от DNS rebinding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostAllowed } from '../src/hosts.ts'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'

const o = { port: 8801, hosts: ['127.0.0.1', '100.103.243.10'], hostname: 'Box.local' }

test('разрешены: петля с портом, адреса из HOST, короткое имя и *.ts.net, имена из SEPIA_ALLOWED_HOSTS', () => {
  for (const h of ['127.0.0.1:8801', 'localhost:8801', '[::1]:8801', '100.103.243.10:8801', 'box:8801', 'box', 'pc.tail1234.ts.net', 'pc.tail1234.ts.net:8801']) assert.equal(hostAllowed(h, o), true, h)
  assert.equal(hostAllowed('sepia.lan:8801', { ...o, extra: ['sepia.lan'] }), true)
  assert.equal(hostAllowed('x.lan:9', { ...o, extra: ['x.lan:9'] }), true)
})

test('отклонены: чужое имя, чужой порт, пустой Host, имя, похожее на разрешённое', () => {
  for (const h of ['evil.example', 'evil.example:8801', 'localhost:80', '127.0.0.1', '127.0.0.1:9999', 'box.evil.com', 'x.ts.net.evil.com', 'box:1']) assert.equal(hostAllowed(h, o), false, h)
  assert.equal(hostAllowed(undefined, o), false)
})

test('сервер отвечает 403 на чужой Host и пускает свой', async () => {
  const config = loadConfig({ PIPELINES_DIR: repoPipelines, PORT: '8801', HOST: '127.0.0.1' })
  const app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
  const bad = await app.inject({ method: 'GET', url: '/health', headers: { host: 'rebind.evil.example:8801' } })
  assert.equal(bad.statusCode, 403)
  assert.equal(bad.json().error, 'host_not_allowed')
  assert.notEqual((await app.inject({ method: 'GET', url: '/health', headers: { host: '127.0.0.1:8801' } })).statusCode, 403)
  await app.close()
})
