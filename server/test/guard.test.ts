import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GuardError, mkdirIn, openNew, openUnique, placeOnce, readablePath, resolveIn, takenIn } from '../src/guard.ts'
import { loadRoots, RootsError, validateRoots } from '../src/roots.ts'
import { planZip } from '../src/zip.ts'
import { testApp } from './helpers.ts'

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof GuardError ? e.code : `другая: ${e}`))

/** Корень `base/root`, рядом `base/root2` (сосед с общим префиксом) и `base/secret` (то, что наружу отдавать нельзя). */
async function sandbox() {
  const base = await mkdtemp(join(tmpdir(), 'sepia-guard-'))
  const root = join(base, 'root')
  for (const d of ['root', 'root2', 'secret']) await mkdir(join(base, d))
  await writeFile(join(base, 'secret', 'key.txt'), 'СЕКРЕТ')
  await writeFile(join(base, 'root2', 'x.txt'), 'сосед')
  await writeFile(join(root, 'ok.txt'), 'своё')
  await symlink(join(base, 'secret'), join(root, 'evil')) // папка-ссылка наружу
  await symlink(join(base, 'secret', 'key.txt'), join(root, 'key-link.txt')) // файл-ссылка наружу
  await symlink(join(base, 'root2'), join(root, 'neighbor')) // на соседа с общим префиксом «root»
  await symlink(join(base, 'нет-такого'), join(root, 'dangling')) // висячая
  return { base, root }
}

test('симлинк внутри корня наружу: и чтение, и запись отказ', async () => {
  const { base, root } = await sandbox()
  assert.equal(await code(readablePath(root, 'evil/key.txt')), 'escape')
  assert.equal(await code(readablePath(root, 'key-link.txt')), 'escape')
  assert.equal(await code(openNew(root, 'evil/new.txt')), 'escape')
  assert.equal(await code(openNew(root, 'evil/deep/new.txt')), 'escape') // даже когда хвоста ещё нет
  assert.equal(await code(openNew(root, 'key-link.txt')), 'escape') // запись «поверх» ссылки на чужой файл
  assert.equal(await code(mkdirIn(root, 'evil/sub')), 'escape')
  assert.equal(await code(openNew(root, 'dangling')), 'escape') // висячая: создание ушло бы по ней
  assert.equal(await readFile(join(base, 'secret', 'key.txt'), 'utf8'), 'СЕКРЕТ')
  await assert.rejects(readFile(join(base, 'secret', 'new.txt')))
  assert.equal(takenIn(root, 'evil/key.txt'), true) // для плана имён чужое — «занято»
})

test('«..», абсолютные пути, NUL, обратная косая, «~» — отказ до диска', async () => {
  const { root } = await sandbox()
  for (const bad of ['../secret/key.txt', 'a/../../secret', '/etc/passwd', 'a\\b', 'a\u0000b', '~/x', 'C:/x', 'a//b', './ok.txt', 'ok.txt/.']) {
    assert.equal(await code(resolveIn(root, bad, 'read')), 'bad_path', JSON.stringify(bad))
    assert.equal(await code(openNew(root, bad)), 'bad_path', JSON.stringify(bad))
  }
})

test('граница по части пути: «/root2» не проходит за «/root»', async () => {
  const { root } = await sandbox()
  assert.equal(await code(readablePath(root, 'neighbor/x.txt')), 'escape')
  assert.equal(await code(openNew(root, 'neighbor/new.txt')), 'escape')
  assert.equal(await code(resolveIn(root, 'ok.txt', 'read')), 'ok')
})

test('скрытое (.ssh, .git) недоступно, в том числе через симлинк внутри корня', async () => {
  const { root } = await sandbox()
  await mkdir(join(root, '.git'))
  await writeFile(join(root, '.git', 'config'), 'x')
  await symlink(join(root, '.git'), join(root, 'innocent'))
  for (const p of ['.git/config', '.ssh/id_rsa', 'a/.env', 'innocent/config']) assert.equal(await code(readablePath(root, p)), 'excluded', p)
  assert.equal(await code(openNew(root, '.ssh/key')), 'excluded')
})

test('существующий файл не перезаписывается; openUnique берёт -2, -3', async () => {
  const { root } = await sandbox()
  assert.equal(await code(openNew(root, 'ok.txt')), 'exists')
  assert.equal(await readFile(join(root, 'ok.txt'), 'utf8'), 'своё')
  const a = await openUnique(root, 'сюда/cat.png')
  await a.handle.writeFile('1'); await a.handle.close()
  const b = await openUnique(root, 'сюда/cat.png')
  await b.handle.writeFile('2'); await b.handle.close()
  const c = await openUnique(root, 'сюда/cat.png')
  await c.handle.close()
  assert.deepEqual([a.rel, b.rel, c.rel], ['сюда/cat.png', 'сюда/cat-2.png', 'сюда/cat-3.png'])
  assert.equal(await readFile(join(root, 'сюда', 'cat.png'), 'utf8'), '1')
  assert.equal(takenIn(root, 'сюда/cat.png'), true)
  assert.equal(takenIn(root, 'сюда/cat-9.png'), false)
})

test('placeOnce (шаг 3): повтор той же записи — тот же файл; чужое под этим именем — -2; половины файла под именем не бывает', async () => {
  const { base, root } = await sandbox()
  const bytes = Buffer.from('готовая картинка')
  const first = await placeOnce(root, 'итог/cat.png', bytes)
  assert.deepEqual([first.rel, first.reused], ['итог/cat.png', false])
  // Воркер умер после записи файла, следующий пришёл с теми же байтами: второго файла нет.
  const again = await placeOnce(root, 'итог/cat.png', bytes)
  assert.deepEqual([again.rel, again.reused], ['итог/cat.png', true])
  // Под этим именем лежит другое содержимое — это не наш файл: его не трогаем, свой кладём рядом.
  const other = await placeOnce(root, 'итог/cat.png', Buffer.from('другая картинка'))
  assert.deepEqual([other.rel, other.reused], ['итог/cat-2.png', false])
  // …и повтор ЭТОЙ записи находит свой -2, а не плодит -3.
  const otherAgain = await placeOnce(root, 'итог/cat.png', Buffer.from('другая картинка'))
  assert.deepEqual([otherAgain.rel, otherAgain.reused], ['итог/cat-2.png', true])
  assert.equal(await readFile(join(root, 'итог', 'cat.png'), 'utf8'), 'готовая картинка')
  // Воркера убили посреди записи: остался временный файл с половиной. Под настоящим именем его нет, повтор его перезаписывает и убирает.
  await writeFile(join(root, 'итог', '.dog.png.part'), 'полови')
  assert.equal(takenIn(root, 'итог/dog.png'), false, 'половина не занимает имя')
  const dog = await placeOnce(root, 'итог/dog.png', Buffer.from('целая собака'))
  assert.deepEqual([dog.rel, dog.reused], ['итог/dog.png', false])
  assert.equal(await readFile(join(root, 'итог', 'dog.png'), 'utf8'), 'целая собака')
  assert.deepEqual((await readdir(join(root, 'итог'))).sort(), ['cat-2.png', 'cat.png', 'dog.png'], 'временных файлов не осталось')
  // Те же запреты, что у остальной записи: наружу по ссылке нельзя.
  assert.equal(await code(placeOnce(root, 'evil/new.png', bytes)), 'escape')
  assert.equal(await code(placeOnce(root, '../x.png', bytes)), 'bad_path')
  assert.deepEqual(await readdir(join(base, 'secret')), ['key.txt'])
})

test('нет корня — запись создаёт его, чтение даёт not_found', async () => {
  const base = await mkdtemp(join(tmpdir(), 'sepia-guard-'))
  assert.equal(await code(readablePath(join(base, 'нет'), 'a.txt')), 'not_found')
  const f = await openNew(join(base, 'нет'), 'a/b.txt')
  await f.handle.close()
  assert.equal(await code(readablePath(join(base, 'нет'), 'a/b.txt')), 'ok')
})

test('корни: $HOME, «/», предки ~/.ssh, ~/.config и ~/Desktop/Projects — отказ с русским сообщением', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sepia-home-'))
  for (const d of ['.ssh', '.config', 'Desktop/Projects', 'Desktop/media']) await mkdir(join(home, d), { recursive: true })
  const one = (path: string) => validateRoots([{ id: 'x', label: 'x', path, mode: 'rw' }], home)
  for (const bad of [home, '/', join(home, 'Desktop'), join(home, '.ssh'), join(home, '.config'), join(home, 'Desktop/Projects')]) {
    assert.throws(() => one(bad), (e: Error) => e instanceof RootsError && /корнем нельзя/.test(e.message), bad)
  }
  assert.throws(() => one('~'.replace('~', home) + '/Desktop/../'), RootsError) // тот же Desktop окольным путём
  assert.equal(one(join(home, 'Desktop/media'))[0]!.path, join(home, 'Desktop/media'))
  assert.throws(() => validateRoots([{ id: 'A b', label: '', path: '/x', mode: 'rw' }], home), /id/)
  assert.throws(() => validateRoots([{ id: 'a', path: '/x', mode: 'zz' }], home), /mode/)
  assert.throws(() => validateRoots([{ id: 'a', path: '/x/y', mode: 'ro' }, { id: 'a', path: '/x/z', mode: 'ro' }], home), /дважды/)
  assert.throws(() => validateRoots([{ id: 'a', path: 'относительный', mode: 'ro' }], home), /абсолютным/)
})

test('корни: без файла — outputs и comfy (если папка есть); файл и SEPIA_ROOTS; outputs есть всегда', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sepia-home-'))
  const out = join(home, 'out')
  assert.deepEqual(loadRoots({}, out, home).map((r) => r.id), ['outputs'])
  await mkdir(join(home, 'Desktop/ComfyUI/output'), { recursive: true })
  const dflt = loadRoots({}, out, home)
  assert.deepEqual(dflt.map((r) => [r.id, r.mode]), [['outputs', 'rw'], ['comfy', 'ro']])
  const file = join(home, 'r.json')
  await writeFile(file, JSON.stringify([{ id: 'media', label: 'Медиа', path: join(home, 'media'), mode: 'ro' }]))
  assert.deepEqual(loadRoots({ SEPIA_ROOTS: file }, out, home).map((r) => r.id), ['outputs', 'media'])
  await writeFile(file, JSON.stringify([{ id: 'all', path: home, mode: 'rw' }]))
  assert.throws(() => loadRoots({ SEPIA_ROOTS: file }, out, home), RootsError)
  await writeFile(file, '{не json')
  assert.throws(() => loadRoots({ SEPIA_ROOTS: file }, out, home), /JSON/)
})

test('HTTP: отдача файлов не идёт по симлинку наружу; GET /fs/roots без путей', async () => {
  const { base, root } = await sandbox()
  const { app } = await testApp({ OUTPUT_ROOT: root })
  const get = (url: string) => app.inject({ url })
  assert.equal((await get('/files/outputs/ok.txt')).body, 'своё')
  for (const p of ['evil/key.txt', 'key-link.txt', 'neighbor/x.txt', '..%2Fsecret%2Fkey.txt', '../secret/key.txt']) {
    const res = await get(`/files/outputs/${p}`)
    assert.equal(res.statusCode, 404, p)
    assert.ok(!res.body.includes('СЕКРЕТ') && !res.body.includes('сосед'), p)
    assert.equal((await get(`/api/files/outputs/${p}`)).statusCode, 404, `/api ${p}`)
  }
  // /outputs/dirs не заходит в папку-ссылку, а /outputs/plan считает чужой файл занятым
  assert.ok(!(await get('/outputs/dirs')).json().dirs.some((d: string) => d.startsWith('evil')))
  const roots = (await get('/fs/roots')).json()
  assert.deepEqual(roots.map((r: { id: string }) => r.id).slice(0, 1), ['outputs'])
  assert.ok(roots.every((r: object) => Object.keys(r).sort().join() === 'id,label,mode'))
  assert.ok(!JSON.stringify(roots).includes(base))
  assert.equal((await get('/api/fs/roots')).statusCode, 200)
})

test('zip: файл-ссылка наружу в архив не попадает, а идёт в «пропущено»', async () => {
  const { root } = await sandbox()
  const step = (path: string) => ({ status: 'succeeded', starred: false, result: { path } })
  const detail = { steps: [step('ok.txt'), step('key-link.txt'), step('evil/key.txt')] } as never
  const plan = await planZip(detail, root, false)
  assert.deepEqual(plan.files.map((f) => f.name), ['ok.txt'])
  assert.deepEqual(plan.skipped, ['key-link.txt', 'evil/key.txt'])
})
