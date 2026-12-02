import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import type { ComfyBatch, ComfyMeta, ComfyResult } from '@contract'
import { api, errorText } from '@/shared/api'
import { batchCount, batchTitle, composeLink } from '@/entities/comfy/lib/feed'
import { openAt, type LbFile } from '@/features/lightbox/model/store'
import { SafeImg } from '@/shared/ui/SafeMedia'
import { countWord } from '@/shared/lib/format'

const SHOWN = 8 // дальше пачка сворачивается: пакет из пятидесяти не должен съесть ленту
const act = 'min-h-9 cursor-pointer min-w-0 whitespace-nowrap rounded-md border border-line px-1 text-[12px] text-mute hover:bg-raise hover:text-ink'

/** Чужой для sepia файл → просмотр на весь экран: только смотреть, без «лучший» и без скрытия. */
const lightboxFiles = (b: ComfyBatch): LbFile[] =>
  b.items.map((i) => ({
    name: i.fsItem, title: i.name,
    candidates: [{ id: i.fsItem, label: i.name, url: i.file, kind: i.kind, path: `${i.folder ? i.folder + '/' : ''}${i.name}`, media: i.width && i.height ? { width: i.width, height: i.height, bytes: i.size } : null, star: null }],
  }))

function MetaPanel({ item }: { item: ComfyResult }) {
  const [state, setState] = useState<{ meta?: ComfyMeta; error?: string } | 'loading'>('loading')
  useEffect(() => {
    let dead = false
    void api.comfyMeta(item.fsItem).then((meta) => { if (!dead) setState({ meta }) }, (e) => { if (!dead) setState({ error: errorText(e) }) })
    return () => { dead = true }
  }, [item.fsItem])
  if (state === 'loading') return <p className="text-[12px] text-mute">Читаю файл…</p>
  if (state.error) return <p role="alert" className="text-[12px] text-st-fail">{state.error}</p>
  const m = state.meta!
  if (!m.hasGraph) return <p className="text-[12px] text-mute">В файле нет графа ComfyUI: его сохранили без метаданных или это не результат ComfyUI.</p>
  const row = (k: string, v: string | number | undefined) => (v === undefined ? null : <div className="flex gap-2"><dt className="w-14 shrink-0 text-mute">{k}</dt><dd className="num min-w-0 break-all">{v}</dd></div>)
  return (
    <dl className="m-0 flex flex-col gap-0.5 text-[12px]">
      {row('Модель', m.model)}
      {row('LoRA', m.loras?.map((l) => (l.strength === undefined ? l.name : `${l.name} · ${l.strength}`)).join(', '))}
      {row('Сид', m.seed)}
      {row('Шаги', m.steps)}
      {m.model === undefined && !m.loras && m.seed === undefined && m.steps === undefined && <p className="text-mute">Граф есть, но модель, сид и шаги в нём не нашлись.</p>}
    </dl>
  )
}

/** Пачка результатов ComfyUI: серый акцент слева, превью сразу, у каждой картинки — «Увеличить это», «В sepia…», «Что внутри». */
export function ComfyBlock({ batch }: { batch: ComfyBatch }) {
  const nav = useNavigate()
  const [all, setAll] = useState(false)
  const [inside, setInside] = useState<string | null>(null)
  const shown = all ? batch.items : batch.items.slice(0, SHOWN)
  const go = (i: ComfyResult, pipeline?: string) => { nav(composeLink(i, pipeline)); window.scrollTo({ top: 0, behavior: 'smooth' }) }
  const files = lightboxFiles(batch)
  return (
    <article className="rounded-lg border border-line border-l-4 border-l-mute bg-panel p-3 md:p-4" aria-label={batchTitle(batch)}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="m-0 min-w-0 basis-full text-[15px] sm:basis-0 sm:flex-1 sm:truncate font-semibold text-ink/80">{batchTitle(batch)}</h3>
        <span className="text-[12px] text-mute">{batchCount(batch.items)} · сделано в самом ComfyUI</span>
      </header>
      <ul className="m-0 mt-3 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3 lg:grid-cols-4">
        {shown.map((i) => (
          <li key={i.fsItem} className="flex min-w-0 flex-col gap-1.5">
            <button type="button" onClick={() => openAt(files, i.fsItem, i.fsItem)} aria-label={`Открыть: ${i.name}`}
              className="relative block w-full cursor-zoom-in overflow-hidden rounded-md border border-line bg-raise" style={{ aspectRatio: i.width && i.height ? String(Math.max(0.6, Math.min(1.8, i.width / i.height))) : '1' }}>
              {i.kind === 'video'
                ? <><SafeImg src={i.thumb} alt={i.name} path={i.name} loading="lazy" className="size-full" /><span aria-hidden className="pointer-events-none absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-[10px] text-white">▶</span></>
                : <SafeImg src={i.thumb} alt={i.name} path={i.name} loading="lazy" className="size-full" />}
            </button>
            <div className="truncate text-[12px] text-mute" title={i.name}>{i.name}</div>
            <button type="button" onClick={() => go(i, 'upscale')} className="min-h-9 cursor-pointer rounded-md border border-accent bg-accent-soft px-2.5 text-[13px] font-medium text-accent hover:brightness-95">Увеличить это</button>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <button type="button" onClick={() => go(i)} className={act}>В sepia…</button>
              <button type="button" aria-expanded={inside === i.fsItem} onClick={() => setInside(inside === i.fsItem ? null : i.fsItem)} className={act}>Что внутри</button>
            </div>
            {inside === i.fsItem && <div className="rounded-md bg-raise p-2"><MetaPanel item={i} /></div>}
          </li>
        ))}
      </ul>
      {batch.items.length > SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 cursor-pointer rounded-md border border-line px-3 py-1.5 text-[13px] hover:bg-raise">
          {all ? 'свернуть' : `показать ещё ${countWord(batch.items.length - SHOWN, 'файл', 'файла', 'файлов')}`}
        </button>
      )}
    </article>
  )
}
