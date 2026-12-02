import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'

test('все пайплайны загружаются и сходятся с графами', async () => {
  const c = await loadPipelines(repoPipelines)
  assert.deepEqual(c.problems, [])
  assert.deepEqual([...c.items.keys()].sort(), ['brand-banner', 'krea2-face', 'krea2-face-only', 'krea2-i2i', 'product-scene', 'style-edit', 'upscale', 'upscale-video'])
})

test('сломанные описания пропускаются с понятным сообщением, остальные живут', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-pl-'))
  await cp(join(repoPipelines, 'upscale'), join(dir, 'upscale'), { recursive: true })
  // нет ноды с таким заголовком
  await mkdir(join(dir, 'broken'))
  const good = JSON.parse(await (await import('node:fs/promises')).readFile(join(repoPipelines, 'upscale', 'pipeline.json'), 'utf8'))
  good.id = 'broken'
  good.params[0].node = 'Нет такой ноды'
  good.each = { param: 'нет-такого', max: 3 }
  await writeFile(join(dir, 'broken', 'pipeline.json'), JSON.stringify(good))
  await cp(join(repoPipelines, 'upscale', 'workflow.api.json'), join(dir, 'broken', 'workflow.api.json'))
  // не проходит схему
  await mkdir(join(dir, 'garbage'))
  await writeFile(join(dir, 'garbage', 'pipeline.json'), '{"id":"garbage"}')
  await writeFile(join(dir, 'garbage', 'workflow.api.json'), '{}')

  const c = await loadPipelines(dir)
  assert.deepEqual([...c.items.keys()], ['upscale'])
  assert.equal(c.problems.length, 2)
  const text = c.problems.join('\n')
  assert.match(text, /«broken» пропущен.*Нет такой ноды/)
  assert.match(text, /each: параметра «нет-такого»/)
  assert.match(text, /«garbage» пропущен.*не подходит под тип Pipeline/)
})
