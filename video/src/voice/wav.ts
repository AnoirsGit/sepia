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

/** Несжатый WAV моно → отсчёты от −1 до 1 и частота. 16 бит — так пишут ESpeech и ffmpeg; float32 — часть библиотек. */
export async function readWav(file: string): Promise<{ rate: number; samples: Float32Array }> {
  const buf = await readFile(file)
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`${file}: это не WAV`)
  }
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('latin1', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    const body = at + 8
    if (id === 'fmt ') {
      let format = buf.readUInt16LE(body)
      // WAVE_FORMAT_EXTENSIBLE: настоящий формат — первые два байта подформата (GUID) в конце куска.
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24)
      fmt = { format, channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) }
    }
    if (id === 'data') {
      if (fmt === null) throw new Error(`${file}: кусок data раньше fmt`)
      if (fmt.channels !== 1) throw new Error(`${file}: каналов ${fmt.channels}, нужен один`)
      const end = Math.min(buf.length, body + size)
      if (fmt.format === 1 && fmt.bits === 16) {
        const samples = new Float32Array(Math.floor((end - body) / 2))
        for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(body + 2 * i) / 32768
        return { rate: fmt.rate, samples }
      }
      if (fmt.format === 3 && fmt.bits === 32) {
        const samples = new Float32Array(Math.floor((end - body) / 4))
        for (let i = 0; i < samples.length; i++) samples[i] = buf.readFloatLE(body + 4 * i)
        return { rate: fmt.rate, samples }
      }
      throw new Error(`${file}: формат ${fmt.format}, ${fmt.bits} бит — читаются только PCM 16 бит и float32`)
    }
    at += 8 + size + (size % 2)
  }
  throw new Error(`${file}: в WAV нет куска data`)
}

/** Отсчёты от −1 до 1 → WAV PCM 16 бит моно. Выше единицы обрезается: иначе число переполнилось бы в щелчок. */
export function encodeWav(samples: Float32Array, rate: number): Buffer {
  const head = silenceWav(0)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * BYTES_PER_SAMPLE, 28)
  const data = Buffer.alloc(samples.length * BYTES_PER_SAMPLE)
  for (const [i, v] of samples.entries()) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 2 * i)
  head.writeUInt32LE(36 + data.length, 4)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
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
