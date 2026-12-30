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
  assert.deepEqual([...c.items.keys()].sort(), ['brand-banner', 'film', 'krea2-face', 'krea2-face-only', 'krea2-i2i', 'product-scene', 'qwen21-edit', 'qwen21-edit-fast', 'qwen21-new', 'rtx-upscale-image', 'rtx-upscale-video', 'seedvr2-image', 'seedvr2-video', 'style-edit', 'upscale', 'upscale-video'])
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

test('группа воркфлоу: три варианта Krea 2 в одной группе, группа без подписи варианта отвергается', async () => {
  const c = await loadPipelines(repoPipelines)
  const krea = [...c.items.values()].map((x) => x.pipeline).filter((p) => p.group?.id === 'krea2')
  assert.deepEqual(krea.sort((a, b) => a.group!.order! - b.group!.order!).map((p) => p.variant), ['простой', 'с лицами', 'только лица'])
  const dir = await mkdtemp(join(tmpdir(), 'sepia-grp-'))
  await cp(join(repoPipelines, 'upscale'), join(dir, 'upscale'), { recursive: true })
  const { readFile } = await import('node:fs/promises')
  const d = JSON.parse(await readFile(join(repoPipelines, 'upscale', 'pipeline.json'), 'utf8'))
  d.group = { id: 'g' }
  await writeFile(join(dir, 'upscale', 'pipeline.json'), JSON.stringify(d))
  const bad = await loadPipelines(dir)
  assert.match(bad.problems.join('\n'), /нужна подпись варианта/)
})
