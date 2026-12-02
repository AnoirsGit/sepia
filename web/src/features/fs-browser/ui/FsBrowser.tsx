import { useEffect, useMemo, useState } from 'react'
import type { FsEntry, FsListing } from '@contract'
import { api, errorText } from '@/shared/api'
import { countWord, formatBytes } from '@/shared/lib/format'
import { IconCheck, IconFolder, IconFolderPlus, IconStar } from '@/shared/ui/icons'
import { crumbs, fsItemName, joinPath, placeText, writablePlaces } from '../model/paths'
import { useFsList, usePlaces, useVisible } from '../model/useFs'

const chip = 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[13px] transition'

/** Миниатюра файла с сервера; сломанная ссылка — тихая плашка, а не значок «битая картинка». */
export function Thumb({ root, path, kind, className = '' }: { root: string; path: string; kind: 'image' | 'video'; className?: string }) {
  const [bad, setBad] = useState(false)
  return (
    <span className={`relative block overflow-hidden bg-raise ${className}`}>
      {!bad && <img src={api.fsThumbUrl(root, path)} alt="" loading="lazy" draggable={false} onError={() => setBad(true)} className="size-full object-cover" />}
      {kind === 'video' && <span aria-hidden className="absolute bottom-1 left-1 grid size-5 place-items-center rounded-full bg-black/60 text-[9px] text-white">▶</span>}
    </span>
  )
}

/** Три последних файла папки — чтобы по виду понять, что в ней лежит. Спрашиваем, только когда строку видно. */
const peeks = new Map<string, Promise<FsEntry[]>>()
function FolderPeek({ root, path, count }: { root: string; path: string; count: number }) {
  const { ref, seen } = useVisible<HTMLSpanElement>()
  const [files, setFiles] = useState<FsEntry[]>([])
  useEffect(() => {
    if (!seen || count === 0) return
    const key = `${root}\0${path}`
    let p = peeks.get(key)
    if (!p) {
      p = api.fsList(root, path, 'new').then((l) => l.entries.filter((e) => e.kind !== 'dir').slice(0, 3))
      peeks.set(key, p)
      setTimeout(() => peeks.delete(key), 30_000) // не вечно: в папку могли положить новое
    }
    let dead = false
    p.then((f) => { if (!dead) setFiles(f) }, () => { peeks.delete(key) })
    return () => { dead = true }
  }, [seen, root, path, count])
  return (
    <span ref={ref} className="flex shrink-0 gap-1" aria-hidden>
      {files.map((f) => <Thumb key={f.name} root={root} path={joinPath(path, f.name)} kind={f.kind === 'video' ? 'video' : 'image'} className="size-10 rounded" />)}
    </span>
  )
}

interface Props {
  /** `folder` — выбрать папку для записи; `files` — отметить файлы и папки как входы. */
  mode: 'folder' | 'files'
  where: { root: string; path: string }
  onGo: (root: string, path: string) => void
  onListing?: (l: FsListing | null) => void
  /** Имена выбранных файлов (`fs:…`): только режим files. */
  selected?: ReadonlySet<string>
  onToggleFile?: (e: FsEntry, dir: string) => void
  onToggleFolder?: (e: FsEntry, dir: string) => void
  /** Показать в режиме files только этот вид файлов. */
  only?: 'image' | 'video'
}

/** Проводник по корням: места сверху, путь крошками, ниже папки и файлы. Один компонент на «Куда сохранить» и «С этого ПК». */
export function FsBrowser({ mode, where, onGo, onListing, selected, onToggleFile, onToggleFolder, only }: Props) {
  const { data, error, loading, reload } = useFsList(where.root, where.path)
  const { places, reload: reloadPlaces } = usePlaces()
  const [making, setMaking] = useState(false)
  const [newName, setNewName] = useState('')
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => { onListing?.(data && data.root === where.root && data.path === where.path ? data : null) }, [data, where.root, where.path, onListing])

  const roots = useMemo(() => (places ? (mode === 'folder' ? places.roots.filter((r) => r.mode === 'rw') : places.roots) : []), [places, mode])
  const favs = useMemo(() => (places ? (mode === 'folder' ? writablePlaces(places.roots, places.favourites) : places.favourites) : []), [places, mode])
  const recent = useMemo(() => (places && mode === 'folder' ? writablePlaces(places.roots, places.recent) : []), [places, mode])
  const fav = places?.favourites.find((f) => f.root === where.root && f.path === where.path)
  const rootLabel = places?.roots.find((r) => r.id === where.root)?.label ?? where.root

  async function toggleFav() {
    setNote(null)
    try {
      if (fav) await api.deletePlace(fav.id)
      else await api.addPlace(where.root, where.path)
      reloadPlaces()
    } catch (e) { setNote(errorText(e)) }
  }

  async function makeDir() {
    const name = newName.trim().replace(/^\/+|\/+$/g, '')
    if (!name) return
    setNote(null)
    try {
      const path = joinPath(where.path, name)
      await api.fsMkdir(where.root, path)
      setMaking(false); setNewName('')
      onGo(where.root, path)
    } catch (e) { setNote(errorText(e)) }
  }

  const entries = data?.entries ?? []
  const dirs = entries.filter((e) => e.kind === 'dir')
  const files = entries.filter((e) => e.kind !== 'dir' && (!only || e.kind === only))
  const here = (e: FsEntry) => joinPath(where.path, e.name)
  const mark = (e: FsEntry): 'none' | 'some' | 'all' => {
    if (!selected) return 'none'
    const n = [...selected].filter((s) => s.startsWith(`${fsItemName(where.root, here(e))}/`)).length
    return n === 0 ? 'none' : n >= (e.media ?? 1) ? 'all' : 'some'
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      {/* Места: корни, избранное, недавние. На телефоне — одна прокручиваемая полоса. */}
      <nav aria-label="Места" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {roots.map((r) => (
          <button key={r.id} type="button" onClick={() => onGo(r.id, '')} aria-current={where.root === r.id && where.path === '' ? 'true' : undefined}
            className={`${chip} ${where.root === r.id && where.path === '' ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-panel hover:bg-raise'}`}>
            <IconFolder size={16} />{r.label}{r.mode === 'ro' && <span className="text-[11px] text-mute">чтение</span>}
          </button>
        ))}
        {favs.map((f) => (
          <button key={f.id} type="button" onClick={() => onGo(f.root, f.path)} title={placeText(places?.roots ?? [], f.root, f.path)}
            className={`${chip} border-line bg-panel hover:bg-raise`}><span className="text-st-cancelling"><IconStar filled size={14} /></span>{f.label}</button>
        ))}
        {recent.map((r) => (
          <button key={`${r.root}:${r.path}`} type="button" onClick={() => onGo(r.root, r.path)} title={placeText(places?.roots ?? [], r.root, r.path)}
            className={`${chip} border-dashed border-line bg-panel text-mute hover:bg-raise hover:text-ink`}>недавно: {r.path.split('/').pop()}</button>
        ))}
      </nav>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-[14px]" aria-label="Путь">
          <li><button type="button" onClick={() => onGo(where.root, '')} className="cursor-pointer rounded px-1 font-medium hover:bg-raise">{rootLabel}</button></li>
          {crumbs(where.path).map((c, i, all) => (
            <li key={c.path} className="flex items-center gap-1 text-mute">
              <span aria-hidden>›</span>
              {i === all.length - 1
                ? <span className="px-1 font-medium text-ink" aria-current="page">{c.name}</span>
                : <button type="button" onClick={() => onGo(where.root, c.path)} className="cursor-pointer rounded px-1 hover:bg-raise hover:text-ink">{c.name}</button>}
            </li>
          ))}
        </ol>
        <div className="flex items-center gap-1">
          {where.path !== '' && (
            <button type="button" onClick={() => void toggleFav()} aria-pressed={!!fav} className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] text-mute hover:bg-raise hover:text-ink">
              <span className={fav ? 'text-st-cancelling' : ''}><IconStar filled={!!fav} size={16} /></span>{fav ? 'в избранном' : 'в избранное'}
            </button>
          )}
          {mode === 'folder' && data?.mode === 'rw' && (
            <button type="button" onClick={() => setMaking((v) => !v)} aria-expanded={making} className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] text-mute hover:bg-raise hover:text-ink">
              <IconFolderPlus size={16} />папка
            </button>
          )}
        </div>
      </div>

      {making && (
        <form onSubmit={(e) => { e.preventDefault(); void makeDir() }} className="flex gap-2">
          <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="название новой папки" aria-label="Название новой папки" autoComplete="off"
            className="num min-h-10 min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1.5 font-sans text-ink placeholder:text-mute" />
          <button type="submit" disabled={!newName.trim()} className="min-h-10 cursor-pointer rounded border border-accent bg-accent-soft px-3 text-accent disabled:opacity-50">Создать</button>
        </form>
      )}
      {note && <p role="alert" className="text-st-fail">{note}</p>}
      {error && <p role="alert" className="text-st-fail">{error}</p>}

      {/* Папка: что лежит внутри (последние файлы), потом подпапки. */}
      {mode === 'folder' && files.length > 0 && (
        <section aria-label="Последние файлы в этой папке">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-mute">Здесь лежит</div>
          <ul className="flex gap-1.5 overflow-hidden">
            {files.slice(0, 8).map((f) => (
              <li key={f.name} title={f.name} className="shrink-0"><Thumb root={where.root} path={here(f)} kind={f.kind === 'video' ? 'video' : 'image'} className="size-14 rounded" /></li>
            ))}
            {files.length > 8 && <li className="grid shrink-0 place-items-center px-1 text-[12px] text-mute">ещё {files.length - 8}</li>}
          </ul>
        </section>
      )}

      <ul className={`flex flex-col gap-1 ${loading ? 'opacity-60' : ''}`} aria-busy={loading} aria-label="Папки">
        {dirs.map((d) => {
          const m = mark(d)
          return (
            <li key={d.name} className="flex items-center gap-1">
              {mode === 'files' && (d.media ?? 0) > 0 && (
                <button type="button" role="checkbox" aria-checked={m === 'all' ? true : m === 'some' ? 'mixed' : false} aria-label={`Выбрать все файлы из «${d.name}»`} onClick={() => onToggleFolder?.(d, where.path)}
                  className={`grid size-9 shrink-0 cursor-pointer place-items-center rounded border ${m === 'none' ? 'border-line bg-panel' : 'border-accent bg-accent text-accent-ink'}`}>
                  {m === 'all' ? <IconCheck size={16} /> : m === 'some' ? <span aria-hidden>–</span> : null}
                </button>
              )}
              <button type="button" onClick={() => onGo(where.root, here(d))}
                className="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md border border-line bg-panel px-3 text-left hover:bg-raise">
                <span className="shrink-0 text-accent"><IconFolder size={20} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{d.name}</span>
                  <span className="block text-[12px] text-mute">{(d.media ?? 0) > 0 ? countWord(d.media!, 'файл', 'файла', 'файлов') : 'нет картинок и видео'}</span>
                </span>
                {(d.media ?? 0) > 0 && <FolderPeek root={where.root} path={here(d)} count={d.media ?? 0} />}
              </button>
            </li>
          )
        })}
        {!loading && !error && dirs.length === 0 && (mode === 'folder' || files.length === 0) && (
          <li className="px-1 py-2 text-mute">{where.path ? 'Подпапок нет.' : 'В корне пока пусто.'}{mode === 'folder' && ' Можно сохранять сюда или создать папку.'}</li>
        )}
      </ul>

      {mode === 'files' && (
        <section aria-label="Файлы">
          {files.length > 0 && (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
              {files.map((f) => {
                const name = fsItemName(where.root, here(f))
                const on = !!selected?.has(name)
                return (
                  <li key={f.name}>
                    <button type="button" role="checkbox" aria-checked={on} onClick={() => onToggleFile?.(f, where.path)} title={`${f.name} · ${formatBytes(f.size)}`}
                      className={`relative block w-full cursor-pointer overflow-hidden rounded-md border text-left ${on ? 'border-accent ring-2 ring-accent' : 'border-line'}`}>
                      <Thumb root={where.root} path={here(f)} kind={f.kind === 'video' ? 'video' : 'image'} className="aspect-square w-full" />
                      <span className="block truncate bg-panel px-1.5 py-0.5 text-[11px] text-mute">{f.name}</span>
                      {on && <span aria-hidden className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-accent text-accent-ink"><IconCheck size={14} /></span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {!loading && !error && files.length === 0 && dirs.length > 0 && <p className="px-1 text-[12px] text-mute">Файлов прямо здесь нет — загляни в папки.</p>}
          {data?.truncated && <p className="mt-2 text-[12px] text-st-cancelling">Показаны не все записи: в папке слишком много. Выбери подпапку или часть.</p>}
        </section>
      )}
      {mode === 'folder' && data?.truncated && <p className="text-[12px] text-st-cancelling">Показаны не все записи.</p>}
      <button type="button" onClick={reload} className="self-start text-[12px] text-mute underline hover:text-ink">обновить список</button>
    </div>
  )
}
