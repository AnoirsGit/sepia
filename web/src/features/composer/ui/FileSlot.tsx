import { useRef, useState } from 'react'
import type { Upload } from '@contract'
import { PcFilesPicker } from '@/features/pc-files/ui/PcFilesPicker'
import { countWord } from '@/shared/lib/format'
import { IconClose, IconPlus, IconUpload } from '@/shared/ui/icons'
import type { Job } from '../model/useJob'

const SHOWN = 7 // две строки по четыре, последняя клетка — «ещё файлы»

function Thumb({ u, dim, onRemove }: { u: Upload; dim: boolean; onRemove: () => void }) {
  const cls = `size-full object-cover ${dim ? 'opacity-30' : ''}`
  const hide = (e: { currentTarget: HTMLElement }) => { e.currentTarget.style.visibility = 'hidden' }
  return (
    <li className="group relative aspect-square min-w-0 overflow-hidden rounded-lg bg-raise" title={dim ? `${u.original} — в это задание не идёт` : u.original}>
      {u.kind === 'video' && !u.thumb
        ? <video src={`${u.url}#t=0.1`} muted preload="metadata" className={cls} />
        : <img src={u.thumb ?? u.url} alt={u.original} onError={hide} className={cls} />}
      <button type="button" aria-label={`Убрать ${u.original}`} onClick={onRemove}
        className="absolute right-1 top-1 grid size-6 cursor-pointer place-items-center rounded-full bg-black/65 text-white opacity-0 hover:bg-black focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <IconClose size={12} />
      </button>
    </li>
  )
}

/** Исходники задания: пустое место зовёт бросить файл, занятое показывает, что именно пойдёт в работу. */
export function FileSlot({ job, title }: { job: Job; title: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [all, setAll] = useState(false)
  const { files, used, busy, media } = job
  const open = () => input.current?.click()
  const picker = <input ref={input} type="file" multiple accept={media ? `${media.type}/*,.zip,application/zip` : 'image/*,video/*,.zip,application/zip'} className="sr-only" tabIndex={-1} aria-label="Выбрать файлы" onChange={(e) => { void job.take([...(e.target.files ?? [])]); e.target.value = '' }} />

  if (!files.length) {
    return (
      <div className="flex flex-col gap-2">
        {picker}
        <button type="button" onClick={open} disabled={busy}
          className="flex min-h-28 w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line-strong bg-[var(--field)] px-4 py-4 text-center transition-colors hover:border-ink/40 hover:bg-raise">
          <span className="text-mute"><IconUpload size={20} /></span>
          <span className="text-[13px] font-medium">{busy ? 'Загружаю…' : title}</span>
          <span className="text-[12px] leading-4 text-mute"><span className="[@media(pointer:coarse)]:hidden">Перетащи сюда, вставь Ctrl+V или нажми. </span>Можно много сразу и zip.</span>
        </button>
        <PcFilesPicker onPick={job.put} only={media?.type as 'image' | 'video' | undefined} className="w-full" />
      </div>
    )
  }
  const cut = !all && files.length > SHOWN + 1
  const shown = cut ? files.slice(0, SHOWN - 1) : files
  return (
    <div className="rounded-xl bg-[var(--field)] p-2">
      {picker}
      <div className="flex items-center justify-between gap-2 px-1 pb-1.5 text-[12px] text-mute">
        <span>{countWord(files.length, 'файл', 'файла', 'файлов')}</span>
        <button type="button" onClick={job.clearFiles} className="quiet">убрать все</button>
      </div>
      <ul className="grid grid-cols-4 gap-1.5" aria-label="Файлы задания">
        {shown.map((u) => <Thumb key={u.name} u={u} dim={!!job.task && !!media && !used.includes(u)} onRemove={() => job.removeFile(u)} />)}
        {cut && <li><button type="button" onClick={() => setAll(true)} className="grid aspect-square w-full cursor-pointer place-items-center rounded-lg bg-raise text-[13px] text-mute hover:text-ink">+{files.length - shown.length}</button></li>}
        <li>
          <button type="button" onClick={open} disabled={busy} aria-label="Добавить ещё файлы" title="Ещё файлы"
            className="grid aspect-square w-full cursor-pointer place-items-center rounded-lg border border-dashed border-line-strong text-mute hover:bg-raise hover:text-ink">{busy ? '…' : <IconPlus size={18} />}</button>
        </li>
      </ul>
      <PcFilesPicker onPick={job.put} only={media?.type as 'image' | 'video' | undefined} className="mt-2 w-full !border-transparent" />
    </div>
  )
}
