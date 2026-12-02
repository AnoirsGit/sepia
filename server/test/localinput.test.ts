import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { placeLocal } from '../src/localinput.ts'

test('вход для локального ComfyUI: жёсткая ссылка в input/sepia, повтор заменяет, имя без слэшей', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-in-'))
  const src = join(dir, 'большое видео.mp4')
  await writeFile(src, 'кадры')
  const name = await placeLocal(join(dir, 'input'), src, 'run-1-video.mp4')
  assert.equal(name, 'sepia/run-1-video.mp4')
  const dest = join(dir, 'input', 'sepia', 'run-1-video.mp4')
  assert.equal((await stat(dest)).ino, (await stat(src)).ino, 'это ссылка, а не копия')
  await writeFile(join(dir, 'b.mp4'), 'другое')
  await placeLocal(join(dir, 'input'), join(dir, 'b.mp4'), 'run-1-video.mp4')
  assert.equal(await readFile(dest, 'utf8'), 'другое', 'повтор шага заменяет файл')
  assert.equal(await readFile(src, 'utf8'), 'кадры', 'оригинал не тронут')
  assert.equal(await placeLocal(join(dir, 'input'), src, 'a/../b.mp4'), 'sepia/a_.._b.mp4')
})
