// Дочерний процесс для теста «загрузка с ответом 413 не держит процесс»: грузит большой файл и молча выходит сам.
import { ComfyClient } from '../../src/providers/comfy.ts'

const c = new ComfyClient(process.argv[2]!)
try {
  await c.upload(new Uint8Array(Number(process.argv[3])), 'big.png')
  console.log('ok')
} catch (e) {
  console.log((e as { failure?: string }).failure ?? (e as Error).message)
}
