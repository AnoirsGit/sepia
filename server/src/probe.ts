// Размер и длина видео через ffprobe. Его может не быть на машине или он может споткнуться на файле —
// тогда возвращаем пустые значения: загрузка от этого не должна падать.
import { execFile } from 'node:child_process'

export interface VideoInfo {
  width: number | null
  height: number | null
  seconds: number | null
}

const EMPTY: VideoInfo = { width: null, height: null, seconds: null }

/** Что ffprobe рассказал о файле; 'no_tool' — ffprobe не запустился (его нет), 'unreadable' — запустился и файл не прочёл. */
function ffprobe(path: string, bin: string): Promise<any | 'no_tool' | 'unreadable'> {
  return new Promise((resolve) => {
    // Без оболочки: путь передаётся отдельным аргументом, подставить в него команду нельзя.
    execFile(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-i', path], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_tool' : 'unreadable')
      try {
        resolve(JSON.parse(stdout))
      } catch {
        resolve('unreadable')
      }
    })
  })
}

const videoStream = (info: any) => (info.streams ?? []).find((s: any) => s.codec_type === 'video')

function basic(info: any): VideoInfo {
  const v = videoStream(info)
  const dur = Number(info.format?.duration ?? v?.duration)
  return {
    width: Number.isInteger(v?.width) ? v.width : null,
    height: Number.isInteger(v?.height) ? v.height : null,
    seconds: Number.isFinite(dur) ? Math.round(dur * 1000) / 1000 : null,
  }
}

export async function probeVideo(path: string, bin = 'ffprobe'): Promise<VideoInfo> {
  const info = await ffprobe(path, bin)
  return typeof info === 'string' ? EMPTY : basic(info)
}

/** Для проверки выхода (шаг 13в): ещё частота кадров и есть ли звук. */
export interface StreamInfo extends VideoInfo {
  fps: number | null
  audio: boolean
}

/** «24/1» → 24; «0/0» и мусор — null. */
function rate(s: unknown): number | null {
  const [a, b] = String(s ?? '').split('/').map(Number)
  return a && b && Number.isFinite(a / b) ? a / b : null
}

/**
 * Видео целиком для сверки «как у входа». Различает «ffprobe нет» и «файл не читается»: первое — не повод считать файл
 * битым («не смог узнать» — не «нет», шаг 13в).
 */
export async function probeStreams(path: string, bin = 'ffprobe'): Promise<StreamInfo | 'no_tool' | 'unreadable'> {
  const info = await ffprobe(path, bin)
  if (info === 'no_tool' || info === 'unreadable') return info
  const v = videoStream(info)
  if (!v) return 'unreadable'
  return {
    ...basic(info),
    // Средняя частота надёжнее «номинальной» r_frame_rate: у видео с телефона с плавающей частотой r_frame_rate бывает 90000.
    fps: rate(v.avg_frame_rate) ?? rate(v.r_frame_rate),
    audio: (info.streams ?? []).some((s: any) => s.codec_type === 'audio'),
  }
}
