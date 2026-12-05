import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { fakeComfyRun } from './fake-comfy.ts'

// Шаг 6б, находка 1 (05.12): ComfyUI отвечает 413, не дочитав тело, а мы продолжали лить тело в сокет — процесс не выходил.
// Проверяем итог, а не путь: процесс, который сделал такую загрузку, завершается сам, и ошибка — input_too_large.
test('загрузка с ранним 413: input_too_large, и процесс сам завершается', async () => {
  const comfy = await fakeComfyRun()
  comfy.flags.rejectEarly = true
  const script = fileURLToPath(new URL('./fixtures/upload-and-exit.ts', import.meta.url))
  const child = spawn(process.execPath, [script, comfy.url, String(200 * 1024 * 1024)], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  const code = await new Promise<number | string | null>((res) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); res('завис') }, 8000)
    child.on('exit', (c) => { clearTimeout(t); res(c) })
  })
  await comfy.close()
  assert.equal(out.trim(), 'input_too_large')
  assert.equal(code, 0, 'процесс должен выйти сам, без убийства')
})
