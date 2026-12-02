import { useId, useMemo, useState } from 'react'
import type { LoraFile, PipelineParam } from '@contract'
import { loraBase, loraLabel, sizeText } from '../model/loras'
import { ALL, useLoras } from '../model/useLoras'

/**
 * Параметр `lora` (стилевая LoRA пайплайна): не фиксированный список, а LoRA его семейства с диска — скачал новую,
 * и она здесь. Выбор с поиском: название, файл, размер, слова-триггеры. У выбранной LoRA триггеры — кнопками:
 * нажал — слово дописалось в подсказку (как в блоке «LoRA»). Значение, которого нет на диске, остаётся видно с пометкой.
 */
export function LoraField({ param, value, onChange, onTrigger }: {
  param: PipelineParam; value: string; onChange: (v: string) => void
  /** Дописать слово в подсказку пайплайна; нет подсказки — нет и кнопок. */
  onTrigger?: (word: string) => void
}) {
  const id = useId()
  const { list } = useLoras(param.family ?? ALL)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const byName = useMemo(() => new Map((list ?? []).map((l) => [l.name, l])), [list])
  const chosen: LoraFile | undefined = byName.get(value)
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (list ?? []).filter((l) => !t || loraLabel(l).toLowerCase().includes(t) || l.name.toLowerCase().includes(t) || l.triggers.some((x) => x.toLowerCase().includes(t)))
  }, [list, q])
  const missing = list !== null && !!value && !chosen

  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{param.label}</label>
      <button
        id={id} type="button" aria-expanded={open} aria-haspopup="listbox" onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded border border-line bg-bg px-2 py-1.5 text-left hover:bg-raise"
      >
        <span className="min-w-0">
          <span className="block truncate font-sans font-medium">{chosen ? loraLabel(chosen) : value ? loraBase(value) : 'не выбрана'}</span>
          <span className="block truncate font-mono text-[11px] text-mute">{value ? `${value}${chosen ? ` · ${sizeText(chosen.bytes)}` : ''}${missing ? ' · файла нет на диске' : ''}` : 'выбери из списка'}</span>
        </span>
        <span aria-hidden className="text-mute">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="mt-1 rounded border border-line bg-panel p-2">
          <input
            type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: название, файл, слово-триггер" aria-label={`Поиск: ${param.label}`}
            className="mb-2 min-h-9 w-full rounded border border-line bg-bg px-2 text-ink placeholder:text-mute"
          />
          {list === null ? <p className="text-mute">Загружаю список LoRA…</p>
            : shown.length === 0 ? <p className="text-mute">{list.length === 0 ? 'На диске нет LoRA этого семейства.' : 'Ничего не нашлось.'}</p>
            : (
              <ul role="listbox" aria-label={param.label} className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                {shown.map((l) => (
                  <li key={l.name} role="option" aria-selected={l.name === value}>
                    <button
                      type="button" onClick={() => { onChange(l.name); setOpen(false); setQ('') }}
                      className={`w-full cursor-pointer rounded border px-2 py-1.5 text-left ${l.name === value ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-raise'}`}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate font-sans font-medium">{loraLabel(l)}</span>
                        <span className="num shrink-0 text-[11px] text-mute">{sizeText(l.bytes)}</span>
                      </span>
                      <span className="block truncate font-mono text-[11px] text-mute">{l.name}</span>
                      {l.triggers.length > 0 && <span className="block truncate text-[12px] text-mute">слова: {l.triggers.join(', ')}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
      {chosen && chosen.triggers.length > 0 && onTrigger && (
        <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-label="Слова-триггеры">
          <span className="text-[12px] text-mute">дописать в подсказку:</span>
          {chosen.triggers.map((t) => <button key={t} type="button" onClick={() => onTrigger(t)} className="min-h-7 cursor-pointer rounded-full border border-line px-2 text-[12px] hover:bg-raise">{t}</button>)}
        </div>
      )}
      {param.hint && <p className="mt-1 text-[12px] text-mute">{param.hint}</p>}
    </div>
  )
}
