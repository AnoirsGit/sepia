// Что лежит в готовом mp4 на самом деле: размер, частота, дорожки, громкость, тишина, поля кадра.
// Мерим файл, а не свойства фильма: проверка должна поймать и то, что рендер сделал не так, как план обещал.
// ffprobe и ffmpeg зовутся с захватом вывода (`spawnRun` из run.ts отдаёт вывод в терминал и не годится).
import { execFile } from 'node:child_process'
import type { AudioFacts, MarginProbe, MediaFacts, PlatformProfile } from '../contract.ts'

/** Запустить программу и вернуть её stdout байтами и stderr текстом. Ненулевой код — исключение с хвостом stderr. */
export function capture(command: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Буфер с запасом: стоп-кадр 1920×1080 в RGB — 6 МБ.
    execFile(command, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const err = stderr.toString('utf8')
      if (error) reject(new Error(`${command} не справился: ${err.trim().split('\n').slice(-2).join(' ') || error.message}`))
      else resolve({ stdout, stderr: err })
    })
  })
}

/** `30/1` или `30000/1001` → число кадров в секунду. */
const rate = (text: string) => {
  const [num, den] = text.split('/').map(Number)
  return den ? num! / den : num!
}

export async function probeMedia(file: string): Promise<MediaFacts> {
  const { stdout } = await capture('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])
  const info = JSON.parse(stdout.toString('utf8'))
  const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video')
  const audio = info.streams.find((s: { codec_type: string }) => s.codec_type === 'audio')
  if (!video) throw new Error(`${file}: в файле нет видеодорожки`)
  // Метаданные собираем со всех уровней: контейнер и каждая дорожка. Ключ — с уровнем, чтобы было видно, где лежит.
  const tags: Record<string, string> = {}
  for (const [key, value] of Object.entries(info.format.tags ?? {})) tags[`format.${key}`] = String(value)
  for (const stream of info.streams) {
    for (const [key, value] of Object.entries(stream.tags ?? {})) tags[`${stream.codec_type}.${key}`] = String(value)
  }
  return {
    width: video.width,
    height: video.height,
    fps: rate(video.avg_frame_rate !== '0/0' ? video.avg_frame_rate : video.r_frame_rate),
    seconds: Number(info.format.duration),
    videoCodec: video.codec_name,
    pixelFormat: video.pix_fmt,
    audioCodec: audio ? audio.codec_name : null,
    tags,
  }
}

/** Порог тишины: тише −50 dBFS дольше полсекунды. Паузы между фразами короче и сюда не попадают. */
export const SILENCE_DB = -50
export const SILENCE_MIN_SECONDS = 0.5

/**
 * Громкость и тишина за один проход ffmpeg: фильтр `silencedetect` пишет отрезки тишины, `ebur128` — итог по
 * EBU R128 (на нём держится и −14 LUFS площадок). `framelog=verbose` прячет строку на каждые 0,1 с: нужен только итог.
 */
export async function probeAudio(file: string, seconds: number): Promise<AudioFacts> {
  const filter = `silencedetect=noise=${SILENCE_DB}dB:d=${SILENCE_MIN_SECONDS},ebur128=peak=true:framelog=verbose`
  const { stderr } = await capture('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', filter, '-f', 'null', '-'])
  const last = (re: RegExp) => {
    const all = [...stderr.matchAll(re)]
    return all.length ? Number(all.at(-1)![1]) : null
  }
  const silences: { start: number; end: number }[] = []
  for (const line of stderr.split('\n')) {
    const start = line.match(/silence_start: (-?[\d.]+)/)
    const end = line.match(/silence_end: ([\d.]+)/)
    if (start) silences.push({ start: Math.max(0, Number(start[1])), end: seconds })
    if (end && silences.length) silences.at(-1)!.end = Number(end[1])
  }
  // Пик тишины ffmpeg пишет как `-inf`: Number даёт NaN, а нам честнее «пика нет».
  const peak = last(/^\s+Peak:\s+(\S+) dBFS/gm)
  return { lufs: last(/^\s+I:\s+(\S+) LUFS/gm), truePeak: peak === null || Number.isNaN(peak) ? null : peak, silences }
}

/** Насколько канал пикселя может отличаться от фона и всё ещё считаться фоном: сжатие h264 даёт шум в пару единиц. */
const BACKGROUND_TOLERANCE = 24

/**
 * Стоп-кадр в `second` и подсчёт пикселей за безопасной зоной, которые не похожи на фон. Фон — цвет угла кадра:
 * угол всегда за зоной, там ничего не рисуется. Кадр рисует всё внутри зоны, поэтому любое пятно в полях — текст
 * или рамка, вылезшие под кнопки площадки.
 */
export async function probeMargins(file: string, profile: PlatformProfile, scene: number, second: number): Promise<MarginProbe> {
  const { width, height, safe } = profile
  const { stdout } = await capture('ffmpeg', [
    '-v', 'error', '-ss', second.toFixed(3), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ])
  if (stdout.length < width * height * 3) throw new Error(`${file}: на ${second.toFixed(1)} с не вышло снять кадр ${width}×${height}`)
  const at = (x: number, y: number) => (y * width + x) * 3
  const bg = [stdout[at(2, 2)]!, stdout[at(2, 2) + 1]!, stdout[at(2, 2) + 2]!]
  const stray = { top: 0, right: 0, bottom: 0, left: 0 }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Угол принадлежит и верхнему, и левому полю; считаем пиксель в первом подходящем, чтобы не удваивать.
      const side = y < safe.top ? 'top' : y >= height - safe.bottom ? 'bottom' : x < safe.left ? 'left' : x >= width - safe.right ? 'right' : null
      if (side === null) continue
      const i = at(x, y)
      const diff = Math.max(Math.abs(stdout[i]! - bg[0]!), Math.abs(stdout[i + 1]! - bg[1]!), Math.abs(stdout[i + 2]! - bg[2]!))
      if (diff > BACKGROUND_TOLERANCE) stray[side]++
    }
  }
  return { scene, second, stray }
}
