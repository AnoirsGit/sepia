import { useState } from 'react'
import type { Candidate } from '@/features/compare/lib/files'
import { CompareViewer } from '@/features/compare/ui/CompareViewer'
import { Notice, Panel } from '@/shared/ui/Panel'
import { IconUpload } from '@/shared/ui/icons'
import { formatBytes } from '@/shared/lib/format'

const kindOf = (f: File): 'image' | 'video' | null =>
  f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name) ? 'image'
  : f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name) ? 'video' : null

/** Файл с диска → сторона сравнения. Адрес объекта живёт только в этой вкладке: на сервер ничего не уходит. */
function toCandidate(f: File, id: string, kind: 'image' | 'video'): Candidate {
  return { id, label: f.name, url: URL.createObjectURL(f), kind, media: { kind, width: null, height: null, seconds: null, bytes: f.size }, gpuSeconds: null, starrable: false }
}

/** Свободное сравнение: два файла с диска, без сервера и без прогона (docs/ui.md §5). */
export function ComparePage() {
  const [a, setA] = useState<Candidate | null>(null)
  const [b, setB] = useState<Candidate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState(false)

  // Старые адреса объектов освобождаем при замене файла; при уходе со страницы не трогаем: в режиме разработки
  // React на ходу «размонтирует» страницу дважды, и освободить адрес, который ещё нужен, было бы хуже утечки.
  function put(files: File[], slot?: 'a' | 'b') {
    setError(null)
    const ok = files.filter((f) => kindOf(f))
    if (!ok.length) { setError('Нужны картинки (png, jpg, webp) или видео (mp4, mov, webm).'); return }
    if (!slot && ok.length >= 2) {
      const [f1, f2] = ok as [File, File]
      if (kindOf(f1) !== kindOf(f2)) { setError('Нужны два файла одного вида: картинка с картинкой или видео с видео.'); return }
      if (a) URL.revokeObjectURL(a.url)
      if (b) URL.revokeObjectURL(b.url)
      setA(toCandidate(f1, 'free-a', kindOf(f1)!)); setB(toCandidate(f2, 'free-b', kindOf(f2)!))
      return
    }
    const f = ok[0]!
    const k = kindOf(f)!
    const target = slot ?? (!a ? 'a' : 'b')
    const other = target === 'a' ? b : a
    if (other && other.kind !== k) { setError('Нужны два файла одного вида: картинка с картинкой или видео с видео.'); return }
    if (target === 'a') { if (a) URL.revokeObjectURL(a.url); setA(toCandidate(f, 'free-a', k)) }
    else { if (b) URL.revokeObjectURL(b.url); setB(toCandidate(f, 'free-b', k)) }
  }

  const ready = a && b
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Сравнение</h1>
      <p className="mb-4 text-mute">Два файла с диска: левый — «до», правый — «после». Файлы никуда не уходят из браузера.</p>

      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); put([...e.dataTransfer.files]) }}
        className={`mb-4 grid gap-3 rounded-md border border-dashed p-3 sm:grid-cols-2 ${over ? 'border-accent bg-raise' : 'border-line bg-panel'}`}
      >
        {([['a', 'До', a], ['b', 'После', b]] as const).map(([slot, title, c]) => (
          <div key={slot} className="flex min-h-16 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent-soft text-accent"><IconUpload /></span>
            <div className="min-w-0 flex-1">
              <div className="font-medium">{title}</div>
              <div className="truncate text-[12px] text-mute">{c ? `${c.label} · ${formatBytes(c.media!.bytes!)}` : 'перетащи сюда или выбери'}</div>
            </div>
            <label className="min-h-9 cursor-pointer rounded-md border border-line px-3 py-1.5 hover:bg-raise focus-within:outline-2">
              {c ? 'Заменить' : 'Выбрать'}
              <input type="file" accept="image/*,video/*" className="sr-only" onChange={(e) => { put([...(e.target.files ?? [])], slot); e.target.value = '' }} />
            </label>
          </div>
        ))}
        <p className="text-[12px] text-mute sm:col-span-2">Можно перетащить оба сразу. С телефона файлы берутся из галереи.</p>
      </div>

      {error && <div className="mb-3"><Notice tone="error">{error}</Notice></div>}
      {ready ? (
        <CompareViewer candidates={[a, b]} aId={a.id} bId={b.id} fileKey={`${a.url}|${b.url}`} sideLabels={['До', 'После']} />
      ) : (
        <Panel className="p-6 text-center text-mute">Выбери два файла — здесь появится окно сравнения.</Panel>
      )}
    </>
  )
}
