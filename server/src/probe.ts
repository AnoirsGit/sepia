// Размер и длина видео, длина звука (шаг 9б) — через ffprobe. Его может не быть на машине или он может споткнуться на
// файле — тогда возвращаем пустые значения: загрузка и шаг от этого не должны падать.
import { execFile } from 'node:child_process'

export interface VideoInfo {
  width: number | null
  height: number | null
  seconds: number | null
}

const EMPTY: VideoInfo = { width: null, height: null, seconds: null }

/** Потоки и формат файла, как их видит ffprobe; null — ffprobe нет или он не разобрал файл. */
function ffprobe(path: string, bin: string): Promise<{ streams?: any[]; format?: { duration?: string } } | null> {
  return new Promise((resolve) => {
    // Без оболочки: путь передаётся отдельным аргументом, подставить в него команду нельзя.
    execFile(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-i', path], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null)
      try { resolve(JSON.parse(stdout)) } catch { resolve(null) }
    })
  })
}

/** Длина в секундах с точностью до миллисекунды: у формата, а нет — у потока. */
function secondsOf(info: { format?: { duration?: string } }, stream: any): number | null {
  const dur = Number(info.format?.duration ?? stream?.duration)
  return Number.isFinite(dur) ? Math.round(dur * 1000) / 1000 : null
}

export async function probeVideo(path: string, bin = 'ffprobe'): Promise<VideoInfo> {
  const info = await ffprobe(path, bin)
  if (!info) return EMPTY
  const v = (info.streams ?? []).find((s) => s.codec_type === 'video')
  return {
    width: Number.isInteger(v?.width) ? v.width : null,
    height: Number.isInteger(v?.height) ? v.height : null,
    seconds: secondsOf(info, v),
  }
}

/** Длина звука в секундах; null — ffprobe нет, он споткнулся или звуковой дорожки в файле нет. */
export async function probeAudio(path: string, bin = 'ffprobe'): Promise<number | null> {
  const info = await ffprobe(path, bin)
  const a = info?.streams?.find((s) => s.codec_type === 'audio')
  return info && a ? secondsOf(info, a) : null
}
