import { useState, type DragEvent } from 'react'
import { Link } from 'react-router'
import type { Candidate } from '@/features/compare/lib/files'
import { CompareViewer } from '@/features/compare/ui/CompareViewer'
import { useSources } from '@/features/compare/model/useSources'
import { inputThumb } from '@/shared/api'
import { Page } from '@/shared/ui/Page'
import { Notice, SectionTitle } from '@/shared/ui/Panel'
import { IconUpload } from '@/shared/ui/icons'
import { countWord, formatBytes } from '@/shared/lib/format'
import { fileKind, placeFiles, type Side } from './lib/sides'

const SIDES: Array<{ side: Side; title: string }> = [{ side: 'a', title: 'До' }, { side: 'b', title: 'После' }]

/** Файл с диска → сторона сравнения. Адрес объекта живёт только в этой вкладке: на сервер ничего не уходит. */
function toCandidate(f: File, side: Side): Candidate {
  const kind = fileKind(f)!
  return { id: `free-${side}`, label: f.name, url: URL.createObjectURL(f), kind, media: { kind, width: null, height: null, seconds: null, bytes: f.size }, gpuSeconds: null, starrable: false }
}

/** Свободное сравнение: два файла с диска, без сервера и без прогона (docs/ui.md, «Сравнение»). */
export function ComparePage() {
  const [pair, setPair] = useState<Record<Side, Candidate | null>>({ a: null, b: null })
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState<Side | 'page' | null>(null)
  const { a, b } = pair

  // Старые адреса объектов освобождаем при замене файла; при уходе со страницы не трогаем: в режиме разработки
  // React на ходу «размонтирует» страницу дважды, и освободить адрес, который ещё нужен, было бы хуже утечки.
  function put(files: File[], side?: Side) {
    const to = placeFiles(files, { a: a?.kind ?? null, b: b?.kind ?? null }, side)
    if ('error' in to) { setError(to.error); return }
    setError(null)
    const next = { ...pair }
    for (const s of ['a', 'b'] as const) {
      const i = to[s]
      if (i == null) continue
      if (pair[s]) URL.revokeObjectURL(pair[s].url)
      next[s] = toCandidate(files[i]!, s)
    }
    setPair(next)
  }
  // Бросили оба сразу — порядок решил проводник, а не человек.
  const swap = () => setPair({ a: b && { ...b, id: 'free-a' }, b: a && { ...a, id: 'free-b' } })

  const drop = (where: Side | 'page') => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setOver(where) },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null) },
    onDrop: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setOver(null); put([...e.dataTransfer.files], where === 'page' ? undefined : where) },
  })
  const input = (side: Side) => <input type="file" multiple accept="image/*,video/*" className="sr-only" onChange={(e) => { put([...(e.target.files ?? [])], side); e.target.value = '' }} />

  return (
    <Page size={a && b ? 'full' : 'default'} title="Сравнить два файла" note={a && b ? undefined : 'Положи рядом две картинки или два ролика с диска и посмотри, что изменилось. Файлы остаются в браузере, на сервер не уходят.'}>
      <div {...drop('page')}>
        {error && <div className="mb-3"><Notice tone="error">{error}</Notice></div>}
        {a && b ? (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
              {SIDES.map(({ side, title }) => (
                <div key={side} className="flex min-w-0 max-w-full items-center gap-2.5">
                  <span className="shrink-0 text-mute">{title}</span>
                  <span className="min-w-0 truncate" title={pair[side]!.label}>{pair[side]!.label} <span className="num text-mute">· {formatBytes(pair[side]!.media!.bytes!)}</span></span>
                  <label className="btn focus-within:outline-2 focus-within:outline-accent">Заменить{input(side)}</label>
                </div>
              ))}
              <button type="button" onClick={swap} className="btn btn-plain">Поменять местами</button>
            </div>
            <CompareViewer candidates={[a, b]} aId={a.id} bId={b.id} fileKey={`${a.url}|${b.url}`} sideLabels={['До', 'После']} />
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {SIDES.map(({ side, title }) => {
                const c = pair[side]
                return (
                  <label key={side} {...drop(side)} className={`relative flex min-h-40 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-2xl border border-dashed p-5 text-center focus-within:outline-2 focus-within:outline-accent sm:min-h-72 ${over === side ? 'border-accent bg-accent-soft' : 'border-line-strong bg-panel hover:bg-raise'}`}>
                    {input(side)}
                    {c
                      ? c.kind === 'video'
                        ? <video src={`${c.url}#t=0.1`} muted preload="metadata" className="max-h-44 max-w-full rounded-lg" />
                        : <img src={c.url} alt="" className="max-h-44 max-w-full rounded-lg" />
                      : <span className="mb-1 text-mute"><IconUpload size={22} /></span>}
                    <span className="mt-1 text-[16px] font-medium">{title}</span>
                    <span className="max-w-full truncate text-[13px] text-mute">{c ? `${c.label} · ${formatBytes(c.media!.bytes!)} — заменить` : 'Перетащи сюда или нажми'}</span>
                  </label>
                )
              })}
            </div>
            <p className="mt-3 text-[13px] text-mute">Можно выбрать или перетащить оба сразу.</p>
            <ReadyFiles />
          </>
        )}
      </div>
    </Page>
  )
}

/** Второй путь: у файла, с которым уже работали, все результаты лежат на своей странице. Ищем по кнопке — это запрос на каждый прогон. */
function ReadyFiles() {
  const [on, setOn] = useState(false)
  const { sources, error } = useSources(on)
  return (
    <section className="mt-8">
      <SectionTitle>Или сравни готовое</SectionTitle>
      <p className="-mt-1.5 mb-3 text-[13px] text-mute">Выбери файл — увидишь всё, что из него получалось, в любые дни и любыми моделями.</p>
      {!on ? <button type="button" onClick={() => setOn(true)} className="btn">Показать мои файлы</button>
        : error ? <Notice tone="error">{error}</Notice>
        : !sources ? <p className="text-[13px] text-mute">Ищу файлы с результатами…</p>
        : sources.length === 0 ? <Notice>Готовых результатов пока нет. <Link to="/" className="text-ink underline underline-offset-4">Поставь задание</Link> — и файл появится здесь.</Notice>
        : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {sources.map((s) => (
              <li key={s.name} className="min-w-0">
                <Link to={`/compare/file/${encodeURIComponent(s.name)}`} className="row">
                  {s.kind === 'video'
                    ? <video src={`${s.url}#t=0.1`} muted preload="metadata" className="size-12 shrink-0 rounded-md bg-stage object-cover" />
                    : <img src={inputThumb(s.name, 96)} alt="" className="size-12 shrink-0 rounded-md bg-stage object-cover" />}
                  <span className="min-w-0"><span className="block truncate text-[14px] font-medium">{s.title}</span><span className="num block text-[12px] text-mute">{countWord(s.results, 'результат', 'результата', 'результатов')} · {countWord(s.runs, 'прогон', 'прогона', 'прогонов')}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}
