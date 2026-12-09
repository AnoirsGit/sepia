// Чтение и запись несжатого WAV и склейка фраз в звук сцены.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RunCommand } from '../contract.ts'
import { spawnRun } from '../run.ts'

// Формат нашей тишины. Частота — как у Qwen3-TTS (кодек 24 кГц), чтобы при склейке ничего не пересчитывалось.
const RATE = 24000
const BYTES_PER_SAMPLE = 2 // 16 бит

/** WAV PCM 16 бит, моно, 24 000 Гц из `samples` нулевых отсчётов: классический заголовок в 44 байта. */
export function silenceWav(samples: number): Buffer {
  const dataSize = samples * BYTES_PER_SAMPLE
  const buf = Buffer.alloc(44 + dataSize) // alloc заполняет нулями — это и есть тишина
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(36 + dataSize, 4) // размер всего, что после этого поля
  buf.write('WAVE', 8, 'latin1')
  buf.write('fmt ', 12, 'latin1')
  buf.writeUInt32LE(16, 16) // размер куска fmt у PCM
  buf.writeUInt16LE(1, 20) // 1 — PCM без сжатия
  buf.writeUInt16LE(1, 22) // каналов
  buf.writeUInt32LE(RATE, 24)
  buf.writeUInt32LE(RATE * BYTES_PER_SAMPLE, 28) // byteRate: байт в секунду
  buf.writeUInt16LE(BYTES_PER_SAMPLE, 32) // байт на отсчёт всех каналов
  buf.writeUInt16LE(16, 34) // бит на отсчёт
  buf.write('data', 36, 'latin1')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

/**
 * Длина несжатого WAV в секундах: размер куска `data` / byteRate из куска `fmt `. Куски перебираются по очереди,
 * а не читаются с 44-го байта: ffmpeg и Python-библиотеки вставляют между `fmt ` и `data` свои куски (LIST и др.).
 */
export async function wavSeconds(file: string): Promise<number> {
  const buf = await readFile(file)
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`${file}: это не WAV`)
  }
  let byteRate: number | null = null
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('latin1', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    if (id === 'fmt ') byteRate = buf.readUInt32LE(at + 8 + 8) // byteRate — с 8-го байта внутри куска
    if (id === 'data') {
      if (byteRate === null) throw new Error(`${file}: кусок data раньше fmt`)
      return size / byteRate
    }
    at += 8 + size + (size % 2) // по правилам RIFF кусок нечётной длины добивается байтом
  }
  throw new Error(`${file}: в WAV нет куска data`)
}

/**
 * Склеить WAV-файлы по порядку в один, с паузой `pauseSeconds` между ними (не в начале и не в конце).
 * Через ffmpeg, а не байтами: настоящая модель может отдать другой формат отсчётов, ffmpeg приведёт всё к нашему.
 * `filter` — цепочка фильтров ffmpeg на склеенный звук (эквалайзер, громкость) в том же запуске.
 */
export async function concatWavs(
  files: string[],
  pauseSeconds: number,
  outFile: string,
  run: RunCommand = spawnRun,
  filter?: string,
): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), 'sepia-concat-'))
  try {
    const inputs: string[] = []
    const pause = join(tmp, 'pause.wav')
    if (pauseSeconds > 0) await writeFile(pause, silenceWav(Math.round(pauseSeconds * RATE)))
    for (const [i, file] of files.entries()) {
      if (i > 0 && pauseSeconds > 0) inputs.push(pause)
      inputs.push(file)
    }
    // Фильтр concat склеивает входы подряд; `[0:a][1:a]…` — звуковые дорожки входов по номерам.
    const labels = inputs.map((_, i) => `[${i}:a]`).join('')
    const args = ['-y', '-v', 'error', ...inputs.flatMap((f) => ['-i', f])]
    // Фильтр реплики идёт после склейки: громкость (loudnorm) меряется по всей реплике, а не по каждой фразе.
    const after = filter ? `[joined];[joined]${filter}` : ''
    args.push('-filter_complex', `${labels}concat=n=${inputs.length}:v=0:a=1${after}[out]`, '-map', '[out]')
    // bitexact — без строки с версией ffmpeg в файле: одинаковые фразы дают одинаковые байты на любой версии.
    args.push('-ar', String(RATE), '-ac', '1', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', outFile)
    await run('ffmpeg', args, tmp)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
