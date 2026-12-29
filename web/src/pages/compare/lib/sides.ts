export type Kind = 'image' | 'video'
export type Side = 'a' | 'b'
interface FileLike { name: string; type: string }

export const fileKind = (f: FileLike): Kind | null =>
  f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name) ? 'image'
  : f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name) ? 'video' : null

/** Какой файл на какую сторону: номера в списке или ошибка словами. `side` — куда бросили; два файла занимают обе. */
export function placeFiles(files: FileLike[], now: { a: Kind | null; b: Kind | null }, side?: Side): { a?: number; b?: number } | { error: string } {
  const mixed = { error: 'Нужны два файла одного вида: картинка с картинкой или видео с видео.' }
  const ok = files.map((f, i) => ({ i, kind: fileKind(f) })).filter((x) => x.kind)
  const [first, second] = ok
  if (!first) return { error: 'Нужны картинки (png, jpg, webp) или видео (mp4, mov, webm).' }
  if (second) return first.kind === second.kind ? { a: first.i, b: second.i } : mixed
  const to = side ?? (now.a ? 'b' : 'a')
  const other = to === 'a' ? now.b : now.a
  return other && other !== first.kind ? mixed : { [to]: first.i }
}
