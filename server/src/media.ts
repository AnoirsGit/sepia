// Что за файл получился у шага: вид и то, что о нём нужно ленте и клиенту, — размер картинки, длина ролика или звука.
// Шаг 9б добавил звук и текст. Они бывают только на выходе пайплайна-команды: на вход sepia по-прежнему берёт картинки
// и видео (`mediaKindOf` в uploads.ts — белый список загрузок и входов `fs:`), здесь — белый список результатов.
import { extname } from 'node:path'
import type { Media, Pipeline } from '../../shared/types.ts'
import { imageSize } from './imagesize.ts'
import { probeAudio, probeVideo } from './probe.ts'

export const AUDIO_EXT = new Set(['wav', 'flac', 'mp3', 'ogg', 'opus', 'm4a'])
export const TEXT_EXT = new Set(['txt', 'md', 'json', 'jsonl', 'srt', 'vtt'])

/** Сколько знаков текста кладётся в сам результат: ленте — чтобы показать, не скачивая файл; целиком он по `url`. */
export const TEXT_HEAD = 500

const extOf = (file: string) => extname(file).slice(1).toLowerCase()

/** Файл результата звука или текста (их отдаёт и `/fs/file`, хотя на вход они не годятся). */
export const isSoundOrText = (file: string) => AUDIO_EXT.has(extOf(file)) || TEXT_EXT.has(extOf(file))

/**
 * Вид результата. Звук и текст — по расширению файла: это правда о том, что лежит на диске, и её знает и команда
 * (`runner.ext`), и любой будущий исполнитель. Остальное — по виду пайплайна, как было до шага 9б.
 */
export function resultKind(p: Pipeline, file: string): Media['kind'] {
  const ext = extOf(file)
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (TEXT_EXT.has(ext)) return 'text'
  return p.kind === 'video' ? 'video' : 'image'
}

export async function mediaOf(kind: Media['kind'], abs: string, bytes: Uint8Array): Promise<Media> {
  if (kind === 'video') {
    const v = await probeVideo(abs)
    return { kind: 'video', width: v.width, height: v.height, seconds: v.seconds, bytes: bytes.length }
  }
  if (kind === 'audio') return { kind: 'audio', width: null, height: null, seconds: await probeAudio(abs), bytes: bytes.length }
  if (kind === 'text') {
    // Считаем знаки, а не байты: кириллица в UTF-8 — два байта на букву, и обрезка по байтам рвала бы букву пополам.
    // Декодируем только начало: знак в UTF-8 — не больше 4 байт, так что (TEXT_HEAD + 1) × 4 байт хватает на TEXT_HEAD
    // знаков и ещё один — по нему видно, что текст длиннее. Мегабайтный ответ целиком в строку не превращается.
    // `stream: true` у обрезанного начала: недорезанный последний знак декодер придержит, а не выдаст «�».
    const head = bytes.subarray(0, (TEXT_HEAD + 1) * 4)
    const chars = [...new TextDecoder().decode(head, { stream: head.length < bytes.length })]
    const text = chars.length > TEXT_HEAD ? `${chars.slice(0, TEXT_HEAD).join('')}…` : chars.join('')
    return { kind: 'text', width: null, height: null, seconds: null, bytes: bytes.length, text }
  }
  const s = imageSize(bytes)
  return { kind: 'image', width: s?.width ?? null, height: s?.height ?? null, seconds: null, bytes: bytes.length }
}
