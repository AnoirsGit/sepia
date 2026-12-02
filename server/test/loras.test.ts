import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { checkFetchUrl, insertLoras, listLoras, startFetch, waitDownloads } from '../src/loras.ts'
import { BadSafetensors, readHeader, topTags } from '../src/safetensors.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { buildWorkflow } from '../src/execute.ts'
import { repoPipelines } from './helpers.ts'

/** Крошечный настоящий .safetensors: заголовок + данные. */
function st(meta?: Record<string, string>, over: { header?: object; data?: number } = {}): Buffer {
  const dataLen = over.data ?? 8
  const header = over.header ?? { ...(meta ? { __metadata__: meta } : {}), w: { dtype: 'F16', shape: [2, 2], data_offsets: [0, 8] } }
  const h = Buffer.from(JSON.stringify(header))
  const len = Buffer.alloc(8)
  len.writeBigUInt64LE(BigInt(h.length))
  return Buffer.concat([len, h, Buffer.alloc(dataLen)])
}
const root = async () => mkdtemp(join(tmpdir(), 'sepia-lora-'))

test('заголовок: хороший читается, плохие — понятные ошибки', async () => {
  const dir = await root()
  await writeFile(join(dir, 'ok.safetensors'), st({ a: 'b' }))
  assert.equal((await readHeader(join(dir, 'ok.safetensors'))).__metadata__.a, 'b')
  const bad: Array<[string, Buffer, RegExp]> = [
    ['short', Buffer.from('abc'), /короткий/],
    ['len', Buffer.concat([Buffer.from([255, 255, 255, 255, 255, 255, 0, 0]), Buffer.alloc(20)]), /длина/],
    ['json', Buffer.concat([Buffer.from([4, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('nope'), Buffer.alloc(4)]), /не JSON/],
    ['arr', st(undefined, { header: [] }), /объектом/],
    ['tensor', st(undefined, { header: { w: { dtype: 'F16' } } }), /описан неверно/],
    ['cut', st(undefined, { data: 2 }), /обрезан/],
  ]
  for (const [n, buf, re] of bad) {
    await writeFile(join(dir, `${n}.safetensors`), buf)
    await assert.rejects(readHeader(join(dir, `${n}.safetensors`)), (e) => e instanceof BadSafetensors && re.test(e.message), n)
  }
})

test('теги: пять самых частых, мусор — пусто', () => {
  const raw = JSON.stringify({ d1: { a: 5, b: 3, c: 1 }, d2: { a: 2, d: 9, e: 1, f: 1, g: 4 } })
  assert.deepEqual(topTags(raw), ['d', 'a', 'g', 'b', 'c'])
  assert.deepEqual(topTags('не json'), [])
})

test('список: метаданные заголовка и парный metadata.json, скрытое и не-safetensors пропущены, фильтр по семейству', async () => {
  const dir = await root()
  await mkdir(join(dir, 'qwen', 'sub'), { recursive: true })
  await mkdir(join(dir, '.hidden'))
  await mkdir(join(dir, 'krea2'))
  await writeFile(join(dir, 'qwen', 'a.safetensors'), st({ 'modelspec.title': 'Акварель', ss_tag_frequency: JSON.stringify({ x: { watercolor: 9, soft: 3 } }) }))
  await writeFile(join(dir, 'qwen', 'sub', 'b.safetensors'), st())
  await writeFile(join(dir, 'qwen', 'b2.safetensors'), st({ ss_output_name: 'имя-из-обучения' }))
  await writeFile(join(dir, 'qwen', 'b2.metadata.json'), JSON.stringify({ model_name: 'Из менеджера', civitai: { trainedWords: ['trig1', 'trig2'] } }))
  await writeFile(join(dir, 'qwen', 'old.ckpt'), 'x')
  await writeFile(join(dir, 'qwen', '.x.part'), 'x')
  await writeFile(join(dir, '.hidden', 'h.safetensors'), st())
  await writeFile(join(dir, 'root.safetensors'), st())
  await writeFile(join(dir, 'krea2', 'k.safetensors'), 'битый заголовок')
  const all = await listLoras(dir)
  assert.deepEqual(all.map((f) => f.name), ['krea2/k.safetensors', 'qwen/a.safetensors', 'qwen/b2.safetensors', 'qwen/sub/b.safetensors', 'root.safetensors'])
  const a = all.find((f) => f.name === 'qwen/a.safetensors')!
  assert.deepEqual([a.family, a.title, a.triggers], ['qwen', 'Акварель', ['watercolor', 'soft']])
  const b2 = all.find((f) => f.name === 'qwen/b2.safetensors')!
  assert.deepEqual([b2.title, b2.triggers], ['Из менеджера', ['trig1', 'trig2']])
  assert.deepEqual(all.find((f) => f.name === 'krea2/k.safetensors')!.triggers, [])
  assert.equal(all.find((f) => f.name === 'root.safetensors')!.family, '')
  assert.deepEqual((await listLoras(dir, 'qwen')).length, 3)
  assert.deepEqual(await listLoras('/нет/такой'), [])
})

async function appWith(loraRoot: string, fetchFn?: typeof fetch) {
  const config = loadConfig({ DATA_DIR: await root(), PIPELINES_DIR: repoPipelines, LORA_ROOT: loraRoot, COMFY_URL: 'http://127.0.0.1:9' })
  return buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null, fetchFn, civitaiToken: 'секрет' })
}
const up = (app: Awaited<ReturnType<typeof appWith>>, q: string, payload: Buffer) =>
  app.inject({ method: 'POST', url: `/loras/upload?${q}`, headers: { 'content-type': 'application/octet-stream' }, payload })

test('загрузка: хороший файл, повтор -2, плохой заголовок, не тот тип, обходы в имени и семействе', async () => {
  const dir = await root()
  const app = await appWith(dir)
  const ok = await up(app, 'family=qwen&name=cat.safetensors', st({ 'modelspec.title': 'Кот' }))
  assert.equal(ok.statusCode, 200)
  assert.deepEqual([ok.json().name, ok.json().title, ok.json().family], ['qwen/cat.safetensors', 'Кот', 'qwen'])
  assert.equal((await up(app, 'family=qwen&name=cat.safetensors', st())).json().name, 'qwen/cat-2.safetensors')
  assert.equal((await app.inject({ url: '/api/loras?family=qwen' })).json().length, 2)

  const bad = await up(app, 'family=qwen&name=bad.safetensors', Buffer.from('это не safetensors, просто текст'))
  assert.equal(bad.statusCode, 400)
  assert.match(bad.json().message, /заголовок|короткий/i)
  assert.equal((await up(app, 'family=qwen&name=x.ckpt', st())).statusCode, 400)
  assert.match((await up(app, 'family=qwen&name=x.pt', st())).json().message, /safetensors/)
  assert.equal((await up(app, 'family=..&name=a.safetensors', st())).statusCode, 400)
  assert.equal((await up(app, 'family=Qwen&name=a.safetensors', st())).statusCode, 400)
  assert.equal((await up(app, 'family=a%2Fb&name=a.safetensors', st())).statusCode, 400)
  assert.equal((await up(app, 'name=a.safetensors', st())).statusCode, 400)
  const sneaky = await up(app, 'family=qwen&name=' + encodeURIComponent('../../evil.safetensors'), st())
  assert.equal(sneaky.json().name, 'qwen/evil.safetensors')
  // после всего в папке семейства нет ни недокачанного, ни чужого
  assert.deepEqual((await readdir(join(dir, 'qwen'))).sort(), ['cat-2.safetensors', 'cat.safetensors', 'evil.safetensors'])
  assert.deepEqual((await readdir(dir)).sort(), ['qwen'])
})

test('ссылки: разрешены только Hugging Face resolve и Civitai download', () => {
  for (const u of ['https://huggingface.co/a/b/resolve/main/x.safetensors', 'https://civitai.com/api/download/models/123?type=Model']) assert.ok(checkFetchUrl(u))
  for (const u of ['http://huggingface.co/a/b/resolve/main/x', 'https://huggingface.co/a/b/blob/main/x', 'https://evil.com/a/b/resolve/x', 'https://huggingface.co.evil.com/a/b/resolve/x',
    'https://civitai.com/models/123', 'https://user:p@civitai.com/api/download/models/1', 'file:///etc/passwd', 'нет']) {
    assert.throws(() => checkFetchUrl(u), /Принимаются|https|не разобрана/, u)
  }
})

test('скачивание: 202 сразу, файл в списке после докачки; переадресация только на CDN; токен только Civitai', async () => {
  const dir = await root()
  const body = st({ ss_output_name: 'скачанная' })
  const calls: Array<{ url: string; auth: string | undefined }> = []
  const fetchFn = (async (u: URL | string, init?: RequestInit) => {
    const url = new URL(String(u))
    calls.push({ url: url.href, auth: (init?.headers as Record<string, string> | undefined)?.authorization })
    if (url.hostname === 'civitai.com') return new Response(null, { status: 307, headers: { location: 'https://civitai-x.r2.cloudflarestorage.com/f?sig=1' } })
    if (url.hostname.endsWith('r2.cloudflarestorage.com')) return new Response(new Uint8Array(body), { headers: { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Кот Мяу.safetensors')}` } })
    if (url.pathname.includes('/evil/')) return new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })
    if (url.pathname.includes('/missing/')) return new Response('нет', { status: 404 })
    if (url.pathname.includes('/junk/')) return new Response('не safetensors вовсе, просто текст', { headers: {} })
    return new Response(new Uint8Array(body))
  }) as typeof fetch
  const app = await appWith(dir, fetchFn)
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/loras/fetch', payload })

  const r = await post({ url: 'https://civitai.com/api/download/models/42', family: 'krea2' })
  assert.equal(r.statusCode, 202)
  assert.deepEqual(r.json(), { accepted: true, name: 'krea2/Кот Мяу.safetensors' })
  await waitDownloads()
  assert.deepEqual((await app.inject({ url: '/loras?family=krea2' })).json().map((f: { name: string; title: string }) => [f.name, f.title]), [['krea2/Кот Мяу.safetensors', 'скачанная']])
  assert.equal(calls[0]!.auth, 'Bearer секрет', 'токен — на civitai.com')
  assert.equal(calls[1]!.auth, undefined, 'на хранилище токен не уходит')

  const hf = await post({ url: 'https://huggingface.co/a/b/resolve/main/дерево.safetensors', family: 'qwen' })
  assert.equal(hf.json().name, 'qwen/дерево.safetensors')
  assert.equal(calls.at(-1)!.auth, undefined)
  await waitDownloads()

  assert.match((await post({ url: 'https://huggingface.co/a/evil/resolve/x.safetensors', family: 'qwen' })).json().message, /evil\.example.*не разрешена/)
  assert.equal((await post({ url: 'https://huggingface.co/a/missing/resolve/x.safetensors', family: 'qwen' })).statusCode, 400)
  assert.equal((await post({ url: 'https://evil.com/a/b/resolve/x.safetensors', family: 'qwen' })).statusCode, 400)
  assert.equal((await post({ url: 'https://huggingface.co/a/b/resolve/x.safetensors', family: '../x' })).statusCode, 400)
  assert.equal((await post({ url: 'https://huggingface.co/a/b/resolve/x.ckpt', family: 'qwen' })).statusCode, 400)
  assert.equal((await post({ family: 'qwen' })).statusCode, 400)

  // скачалось, но это не safetensors: в списке не появляется, недокачанного не остаётся
  const logs: string[] = []
  await startFetch(dir, 'qwen', 'https://huggingface.co/a/junk/resolve/x.safetensors', { fetchFn, log: (m) => logs.push(m) })
  await waitDownloads()
  assert.match(logs.join('\n'), /не скачалась/)
  assert.deepEqual((await listLoras(dir, 'qwen')).map((f) => f.name), ['qwen/дерево.safetensors'])
  assert.deepEqual((await readdir(join(dir, 'qwen'))).filter((n) => n.startsWith('.')), [])
})

test('граф: цепочка загрузчиков встаёт после «Skin LoRA» (style-edit), потребители переключены на последний', async () => {
  const c = await loadPipelines(repoPipelines)
  const lp = c.items.get('style-edit')!
  const wf = structuredClone(lp.workflow)
  insertLoras(wf, 'Skin LoRA', [{ name: 'qwen/a.safetensors', strength: 0.7 }, { name: 'qwen/b.safetensors', strength: -0.5 }])
  assert.deepEqual(wf.sepia_lora_1!.inputs, { model: ['7', 0], lora_name: 'qwen/a.safetensors', strength_model: 0.7 })
  assert.deepEqual(wf.sepia_lora_2!.inputs, { model: ['sepia_lora_1', 0], lora_name: 'qwen/b.safetensors', strength_model: -0.5 })
  assert.deepEqual(wf['3']!.inputs.model, ['sepia_lora_2', 0], 'ModelSamplingAuraFlow читал «Skin LoRA», теперь — последнюю свою')
  assert.deepEqual(wf['7']!.inputs.model, ['8', 0], 'сама нода «Skin LoRA» не тронута')
  assert.deepEqual(lp.workflow['3']!.inputs.model, ['7', 0], 'граф пайплайна не испорчен')
  const same = structuredClone(lp.workflow)
  insertLoras(same, 'Skin LoRA', [])
  assert.deepEqual(same, lp.workflow)
  assert.throws(() => insertLoras(structuredClone(lp.workflow), 'нет такой', [{ name: 'a', strength: 1 }]), /нет ноды/)
})

test('граф krea2-i2i: после «Style LoRA» KSampler читает последнюю; buildWorkflow зовёт вставку по описанию', async () => {
  const c = await loadPipelines(repoPipelines)
  const lp = c.items.get('krea2-i2i')!
  const wf = buildWorkflow(lp, { pipeline: 'krea2-i2i', params: {}, items: [], vary: null, save: null, loras: [{ name: 'krea2/x.safetensors', strength: 1 }] }, {}, 'sepia/r/1')
  assert.deepEqual(wf['150']!.inputs.model, ['sepia_lora_1', 0])
  assert.deepEqual(wf.sepia_lora_1!.inputs.model, ['84', 0])
  const without = buildWorkflow(lp, { pipeline: 'krea2-i2i', params: {}, items: [], vary: null, save: null }, {}, 'sepia/r/1')
  assert.deepEqual(without['150']!.inputs.model, ['84', 0])
})

test('запрос: LoRA проверяются, входят в хэш', async () => {
  const dir = await root()
  const app = await appWith(dir)
  await up(app, 'family=qwen&name=a.safetensors', st())
  await up(app, 'family=krea2&name=k.safetensors', st())
  const q = (loras: unknown, pipelineId = 'style-edit') => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId, params: {}, items: ['x.png'], loras } })
  const base = (await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'style-edit', params: {}, items: ['x.png'] } })).json().paramsHash
  const ok = await q([{ name: 'qwen/a.safetensors', strength: 0.8 }])
  assert.equal(ok.statusCode, 200)
  assert.notEqual(ok.json().paramsHash, base)
  assert.equal((await q([])).json().paramsHash, base, 'пустой список хэш не меняет')
  const bad: Array<[unknown, string, RegExp]> = [
    [[{ name: 'qwen/нет.safetensors', strength: 1 }], 'style-edit', /не найдена/],
    [[{ name: 'krea2/k.safetensors', strength: 1 }], 'style-edit', /не из семейства «qwen»/],
    [[{ name: 'qwen/a.safetensors', strength: 3 }], 'style-edit', /от -2 до 2/],
    [[{ name: 'qwen/a.safetensors', strength: 'x' }], 'style-edit', /от -2 до 2/],
    [[{ name: '../a.safetensors', strength: 1 }], 'style-edit', /нужен путь/],
    [Array.from({ length: 7 }, () => ({ name: 'qwen/a.safetensors', strength: 1 })), 'style-edit', /не больше 6/],
    [[{ name: 'qwen/a.safetensors', strength: 1 }], 'upscale', /не принимает свои LoRA/],
    ['строка', 'style-edit', /списком/],
  ]
  for (const [loras, id, re] of bad) {
    const r = await q(loras, id)
    assert.equal(r.statusCode, 400, JSON.stringify(loras))
    assert.match(r.json().message, re)
  }
})

test('семейство по записи в файле важнее папки: LoRA Krea 2 в loras/krea — это krea2 (02.12)', async () => {
  const { familyOfSync, validateLoras } = await import('../src/loras.ts')
  const dir = await root()
  await mkdir(join(dir, 'krea'))
  await mkdir(join(dir, 'qwen'))
  await writeFile(join(dir, 'krea', 'g.safetensors'), st({ ss_base_model_version: 'krea2', 'modelspec.architecture': 'Krea-2/lora' }))
  await writeFile(join(dir, 'krea', 'old.safetensors'), st({ ss_base_model_version: 'flux1' }))
  await writeFile(join(dir, 'qwen', 'arch.safetensors'), st({ 'modelspec.architecture': 'Qwen-Image/lora' }))
  const all = await listLoras(dir)
  assert.equal(all.find((f) => f.name === 'krea/g.safetensors')!.family, 'krea2')
  assert.equal(all.find((f) => f.name === 'krea/old.safetensors')!.family, 'krea', 'незнакомая модель — решает папка')
  assert.equal(all.find((f) => f.name === 'qwen/arch.safetensors')!.family, 'qwen')
  assert.deepEqual((await listLoras(dir, 'krea2')).map((f) => f.name), ['krea/g.safetensors'])
  assert.equal(familyOfSync(dir, 'krea/g.safetensors'), 'krea2')
  assert.equal(familyOfSync(dir, 'krea/нет.safetensors'), undefined)
  const lookup = (n: string) => familyOfSync(dir, n)
  assert.deepEqual(validateLoras({ family: 'krea2' }, [{ name: 'krea/g.safetensors', strength: 0.8 }], lookup), [])
  assert.match(validateLoras({ family: 'krea2' }, [{ name: 'krea/old.safetensors', strength: 0.8 }], lookup)[0]!, /не из семейства/)
  assert.match(validateLoras({ family: 'krea2' }, [{ name: 'krea2/нет.safetensors', strength: 1 }], lookup)[0]!, /не найдена/)
})

test('название-номер задания обучения не показывается: подписью будет имя файла', async () => {
  const dir = await root()
  await mkdir(join(dir, 'krea2'))
  await writeFile(join(dir, 'krea2', 'g.safetensors'), st({ 'modelspec.title': 'dacdp9te878c73ae3340', ss_output_name: 'dacdp9te878c73ae3340' }))
  await writeFile(join(dir, 'krea2', 'h.safetensors'), st({ 'modelspec.title': 'dacdp9te878c73ae3340', ss_output_name: 'Film grain' }))
  const all = await listLoras(dir)
  assert.equal(all.find((f) => f.name === 'krea2/g.safetensors')!.title, null)
  assert.equal(all.find((f) => f.name === 'krea2/h.safetensors')!.title, 'Film grain')
})

test('ручной выбор семейства: приоритет, проверки маршрута, validateLoras, снятие (02.12)', async () => {
  const { familyOfSync, validateLoras } = await import('../src/loras.ts')
  const { openFamilyStore } = await import('../src/families.ts')
  const dir = await root()
  const file = join(await root(), 'families.json')
  await mkdir(join(dir, 'krea'))
  await writeFile(join(dir, 'krea', 'g.safetensors'), st({ ss_base_model_version: 'krea2' })) // в файле: krea2
  await writeFile(join(dir, 'krea', 'plain.safetensors'), st()) // в файле ничего: папка «krea»
  const fam = openFamilyStore(file)

  let all = await listLoras(dir, undefined, fam)
  assert.deepEqual(all.map((f) => [f.family, f.familySource]), [['krea2', 'file'], ['krea', 'folder']])
  fam.set('lora', 'krea/g.safetensors', 'qwen') // ручной выбор важнее записи в файле
  fam.set('lora', 'krea/plain.safetensors', 'krea2')
  all = await listLoras(dir, undefined, fam)
  assert.deepEqual(all.map((f) => [f.family, f.familySource]), [['qwen', 'manual'], ['krea2', 'manual']])
  assert.deepEqual((await listLoras(dir, 'krea2', fam)).map((f) => f.name), ['krea/plain.safetensors'])
  assert.equal(familyOfSync(dir, 'krea/g.safetensors', fam), 'qwen')
  const lookup = (n: string) => familyOfSync(dir, n, fam)
  assert.deepEqual(validateLoras({ family: 'krea2' }, [{ name: 'krea/plain.safetensors', strength: 1 }], lookup), [], 'папка «krea», но выбрано krea2')
  assert.match(validateLoras({ family: 'krea2' }, [{ name: 'krea/g.safetensors', strength: 1 }], lookup)[0]!, /не из семейства/)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).lora['krea/g.safetensors'], 'qwen', 'запись в свой файл')
  assert.equal(openFamilyStore(file).get('lora', 'krea/g.safetensors'), 'qwen', 'переживает перезапуск')
  assert.deepEqual((await readdir(join(file, '..'))).filter((n) => n.endsWith('.tmp')), [], 'временного файла не осталось')

  // через маршруты: те же правила, и в корне, и под /api
  const loraRoot = await root()
  await mkdir(join(loraRoot, 'krea'))
  await writeFile(join(loraRoot, 'krea', 'plain.safetensors'), st())
  const config = loadConfig({ DATA_DIR: await root(), PIPELINES_DIR: repoPipelines, LORA_ROOT: loraRoot, COMFY_URL: 'http://127.0.0.1:9', LORA_FAMILIES_FILE: join(await root(), 'f.json') })
  const app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
  const post = (payload: object, prefix = '') => app.inject({ method: 'POST', url: `${prefix}/loras/family`, payload })
  assert.deepEqual((await app.inject({ url: '/api/loras/families' })).json(), [{ id: 'krea2', label: 'Krea 2' }, { id: 'qwen', label: 'Qwen' }])
  assert.equal((await post({ name: 'krea/plain.safetensors', family: 'flux' })).statusCode, 400, 'семейство не из пайплайнов')
  assert.equal((await post({ name: '../x.safetensors', family: 'qwen' })).statusCode, 404, 'путь не из списка')
  assert.equal((await post({ name: 'krea/нет.safetensors', family: 'qwen' }, '/api')).statusCode, 404)
  assert.equal((await post({ family: 'qwen' })).statusCode, 400)
  const set = await post({ name: 'krea/plain.safetensors', family: 'krea2' }, '/api')
  assert.equal(set.statusCode, 200)
  assert.equal(set.json().family, 'krea2')
  assert.equal(set.json().familySource, 'manual')
  assert.equal((await app.inject({ url: '/loras?family=krea2' })).json().length, 1)
  const run = (loras: unknown) => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'krea2-i2i', params: {}, items: ['a.png'], loras } })
  assert.doesNotMatch((await run([{ name: 'krea/plain.safetensors', strength: 1 }])).body, /не из семейства/, 'validateLoras принимает вручную выбранное')
  const cleared = await post({ name: 'krea/plain.safetensors', family: null })
  assert.equal(cleared.json().familySource, 'folder', 'после снятия — снова по папке')
  assert.equal(cleared.json().family, 'krea')
  assert.match((await run([{ name: 'krea/plain.safetensors', strength: 1 }])).json().message, /не из семейства/)
})

test('скачивание дольше срока на соединение доходит: срок только до заголовков', async () => {
  const dir = await root()
  const body = st({ ss_output_name: 'медленная' })
  const fetchFn = (async (_u: URL | string, init?: RequestInit) => {
    let i = 0
    const half = Math.floor(body.length / 2)
    const parts = [body.subarray(0, half), body.subarray(half)]
    const rs = new ReadableStream({
      async pull(c) {
        if (init?.signal?.aborted) return c.error(new Error('abort'))
        await new Promise((r) => setTimeout(r, 120)) // тело идёт дольше connectMs
        if (init?.signal?.aborted) return c.error(new Error('abort'))
        if (i < parts.length) c.enqueue(new Uint8Array(parts[i++]!)); else c.close()
      },
    })
    init?.signal?.addEventListener('abort', () => { try { rs.cancel() } catch { /* уже закрыт */ } })
    return new Response(rs)
  }) as typeof fetch
  const logs: string[] = []
  await startFetch(dir, 'qwen', 'https://huggingface.co/a/b/resolve/x/slow.safetensors', { fetchFn, connectMs: 60, log: (m) => logs.push(m) })
  await waitDownloads()
  assert.deepEqual((await listLoras(dir, 'qwen')).map((f) => f.name), ['qwen/slow.safetensors'], logs.join('\n'))
})

test('тело молчит дольше idleMs — загрузка обрывается, .part убран', async () => {
  const dir = await root()
  const fetchFn = (async () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }))) as typeof fetch
  const logs: string[] = []
  await startFetch(dir, 'qwen', 'https://huggingface.co/a/b/resolve/x/stuck.safetensors', { fetchFn, idleMs: 80, log: (m) => logs.push(m) })
  await waitDownloads()
  assert.match(logs.join('\n'), /не скачалась/)
  assert.deepEqual((await readdir(join(dir, 'qwen'))).filter((n) => n.startsWith('.')), [])
})

test('settle не затирает файл: одновременные загрузки одного имени получают -2, -3', async () => {
  const { storeLora } = await import('../src/loras.ts')
  const dir = await root()
  const mk = (tag: string) => storeLora(dir, 'qwen', 'same.safetensors', Readable.from([st({ ss_output_name: tag })]))
  const got = await Promise.all([mk('a'), mk('b'), mk('c')])
  assert.deepEqual(got.map((f) => f.name).sort(), ['qwen/same-2.safetensors', 'qwen/same-3.safetensors', 'qwen/same.safetensors'])
  assert.deepEqual(new Set(got.map((f) => f.title)), new Set(['a', 'b', 'c']))
})

test('listLoras удаляет .part старше суток и не трогает свежий', async () => {
  const { utimes } = await import('node:fs/promises')
  const dir = await root()
  await mkdir(join(dir, 'qwen'))
  const old = join(dir, 'qwen', '.fetch-old.part'), fresh = join(dir, 'qwen', '.fetch-new.part')
  await writeFile(old, 'x'); await writeFile(fresh, 'x')
  const t = new Date(Date.now() - 25 * 3600_000)
  await utimes(old, t, t)
  await listLoras(dir)
  assert.deepEqual((await readdir(join(dir, 'qwen'))).sort(), ['.fetch-new.part'])
})
