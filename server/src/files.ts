// Отдача файлов с поддержкой Range: браузер перематывает видео, запрашивая кусок «bytes=1000-».
// Сделано руками, без @fastify/static: нужен один обработчик на ~40 строк, и его можно объяснить по строкам;
// тот же обработчик отдаёт и собранный интерфейс.
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type { FastifyReply, FastifyRequest } from 'fastify'

export const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  // Звук и текст — результаты пайплайна-команды (шаг 9б): с верным типом браузер играет и показывает их сам.
  '.wav': 'audio/wav', '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4',
  '.md': 'text/markdown; charset=utf-8', '.jsonl': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json',
}

/** «bytes=a-b», «bytes=a-», «bytes=-n» → границы включительно; 'bad' — не разобрали или за пределами файла. */
export function parseRange(header: string, size: number): { start: number; end: number } | 'bad' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'bad'
  let start: number
  let end: number
  if (m[1] === '') { // «последние n байт»
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  return start >= size || start > end ? 'bad' : { start, end }
}

/** Отдаёт файл целиком (200) или куском (206). false — файла нет, решать вызывающему. */
export async function sendFile(req: FastifyRequest, reply: FastifyReply, absPath: string): Promise<boolean> {
  let size: number
  try {
    const s = await stat(absPath)
    if (!s.isFile()) return false
    size = s.size
  } catch {
    return false
  }
  reply.header('accept-ranges', 'bytes').type(MIME[extname(absPath).toLowerCase()] ?? 'application/octet-stream')
  const range = req.headers.range
  if (range) {
    const r = parseRange(range, size)
    if (r === 'bad') {
      reply.code(416).header('content-range', `bytes */${size}`).send()
      return true
    }
    reply.code(206).header('content-range', `bytes ${r.start}-${r.end}/${size}`).header('content-length', r.end - r.start + 1)
    reply.send(createReadStream(absPath, { start: r.start, end: r.end }))
    return true
  }
  reply.header('content-length', size)
  reply.send(createReadStream(absPath))
  return true
}
