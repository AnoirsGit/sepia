import { useId, useRef, useState } from 'react'
import type { PipelineParam, Upload } from '@contract'
import { api, errorText } from '@/shared/api'
import { countWord, formatBytes, formatDuration } from '@/shared/lib/format'
import { PcFilesPicker } from '@/features/pc-files/ui/PcFilesPicker'
import { mergePicked } from '@/features/fs-browser/model/paths'

interface Props {
  param: PipelineParam
  /** Параметр `each`: принимает много файлов или один архив — и каждая картинка станет шагом. */
  many: boolean
  max?: number
  value: Upload[]
  onChange: (u: Upload[]) => void
}

export function MediaField({ param, many, max, value, onChange }: Props) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const kind = param.type === 'video' ? 'video' : 'image'

  async function take(files: File[]) {
    if (!files.length) return
    setBusy(true); setError(null)
    try {
      const batches = await Promise.all(files.map((f) => api.upload(f, f.name)))
      const got = batches.flat()
      // Поле «картинки» не берёт ролики и наоборот: иначе шаг упал бы уже на карте.
      if (got.some((u) => u.kind !== kind)) throw new Error(kind === 'video' ? 'Здесь нужны видео (mp4, mov, webm), а не картинки.' : 'Здесь нужны картинки, а не видео.')
      const next = many ? [...value, ...got] : got.slice(0, 1)
      if (max && next.length > max) throw new Error(`Слишком много: у этого пайплайна не больше ${max}.`)
      onChange(next)
      const zip = files.length === 1 && /\.zip$/i.test(files[0]!.name)
      // Именно это обещает docs/ui.md: видно, что внутри и сколько выйдет шагов.
      setNote(
        many
          ? zip
            ? `в архиве ${countWord(got.length, 'картинка', 'картинки', 'картинок')} → ${countWord(next.length, 'шаг', 'шага', 'шагов')}`
            : `${kind === 'video' ? countWord(next.length, 'ролик', 'ролика', 'роликов') : countWord(next.length, 'картинка', 'картинки', 'картинок')} → ${countWord(next.length, 'шаг', 'шага', 'шагов')}`
          : null,
      )
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  // «С этого ПК»: те же правила, что у загрузки — вид файла, лимит шагов, один файл в одиночном поле.
  function pickFromPc(got: Upload[]) {
    setError(null)
    try {
      if (got.some((u) => u.kind !== kind)) throw new Error(kind === 'video' ? 'Здесь нужны видео (mp4, mov, webm), а не картинки.' : 'Здесь нужны картинки, а не видео.')
      const merged = many ? mergePicked(value, got, max) : { list: got.slice(0, 1), added: Math.min(got.length, 1), over: false }
      if (merged.over) throw new Error(`Слишком много: у этого пайплайна не больше ${max}.`)
      onChange(merged.list)
      setNote(many ? `${countWord(merged.list.length, 'файл', 'файла', 'файлов')} → ${countWord(merged.list.length, 'шаг', 'шага', 'шагов')}` : null)
    } catch (e) { setError(errorText(e)) }
  }

  const shown = value.slice(0, 12)
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">
        {param.label}{param.required && <span className="text-accent"> *</span>}
      </label>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]) }}
        className={`rounded-md border border-dashed p-3 transition ${over ? 'border-accent bg-raise' : 'border-line bg-panel'}`}
      >
        <input
          ref={input} id={id} type="file" className="sr-only" multiple={many}
          accept={kind === 'video' ? 'video/*' : many ? 'image/*,.zip,application/zip' : 'image/*'}
          onChange={(e) => void take([...(e.target.files ?? [])])}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button" onClick={() => input.current?.click()} disabled={busy}
            className="min-h-9 cursor-pointer rounded border border-line px-3 py-1.5 hover:bg-raise disabled:opacity-50"
          >
            {busy ? 'Загружаю…' : kind === 'video' ? (many ? 'Выбрать видео' : 'Выбрать видео') : many ? 'Выбрать файлы или архив' : 'Выбрать картинку'}
          </button>
          <PcFilesPicker compact only={kind} onPick={pickFromPc} />
          <span className="text-mute">или перетащи сюда{kind === 'video' ? ' (mp4, mov, webm)' : many ? ' (картинки или zip)' : ''}</span>
        </div>
        {param.hint && <p className="mt-2 text-[12px] text-mute">{param.hint}</p>}
        {note && <p className="num mt-2 text-accent" aria-live="polite">{note}</p>}
        {value.length > 0 && (
          <>
            <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2">
              {shown.map((u, i) => (
                <li key={u.name + i} className="overflow-hidden rounded border border-line bg-bg" title={`${u.original} · ${formatBytes(u.bytes)}`}>
                  {u.thumb
                    ? <img src={u.thumb} alt={u.original} className="aspect-square w-full object-cover" />
                    : u.kind === 'video'
                    ? <video src={`${u.url}#t=0.1`} muted preload="metadata" className="aspect-square w-full bg-stage object-cover" />
                    : u.url ? <img src={u.url} alt={u.original} className="aspect-square w-full object-cover" /> : <div className="aspect-square" />}
                  <div className="truncate px-1 py-0.5 text-[10px] text-mute">{u.original}</div>
                  {u.kind === 'video' && <div className="num truncate px-1 pb-0.5 text-[10px] text-mute">{u.seconds != null ? formatDuration(u.seconds) : '—'}{u.width && u.height ? ` · ${u.width}×${u.height}` : ''}</div>}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex items-center justify-between text-[12px] text-mute">
              <span className="num">{value.length > shown.length ? `и ещё ${value.length - shown.length}` : ' '}</span>
              <button type="button" className="cursor-pointer underline hover:text-ink" onClick={() => { onChange([]); setNote(null) }}>
                убрать всё
              </button>
            </div>
          </>
        )}
        {error && <p role="alert" className="mt-2 text-st-fail">{error}</p>}
      </div>
    </div>
  )
}
