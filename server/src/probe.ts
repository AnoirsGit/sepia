// Размер и длина видео через ffprobe. Его может не быть на машине или он может споткнуться на файле —
// тогда возвращаем пустые значения: загрузка от этого не должна падать.
import { execFile } from 'node:child_process'

export interface VideoInfo {
  width: number | null
  height: number | null
  seconds: number | null
}

const EMPTY: VideoInfo = { width: null, height: null, seconds: null }

export function probeVideo(path: string, bin = 'ffprobe'): Promise<VideoInfo> {
  return new Promise((resolve) => {
    // Без оболочки: путь передаётся отдельным аргументом, подставить в него команду нельзя.
    execFile(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-i', path], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(EMPTY)
      try {
        const info = JSON.parse(stdout)
        const v = (info.streams ?? []).find((s: any) => s.codec_type === 'video')
        const dur = Number(info.format?.duration ?? v?.duration)
        resolve({
          width: Number.isInteger(v?.width) ? v.width : null,
          height: Number.isInteger(v?.height) ? v.height : null,
          seconds: Number.isFinite(dur) ? Math.round(dur * 1000) / 1000 : null,
        })
      } catch {
        resolve(EMPTY)
      }
    })
  })
}
