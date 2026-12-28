import { useId, useMemo, useState } from 'react'
import type { LoraFile, PipelineParam } from '@contract'
import { FormRow } from '@/shared/ui/FormRow'
import { IconChevronDown } from '@/shared/ui/icons'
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
    <FormRow label={param.label} htmlFor={id} hint={param.hint}>
      <button
        id={id} type="button" aria-expanded={open} aria-haspopup="listbox" onClick={() => setOpen((v) => !v)}
        className="field flex cursor-pointer items-center justify-between gap-2 text-left"
      >
        <span className="min-w-0">
          <span className="block truncate">{chosen ? loraLabel(chosen) : value ? loraBase(value) : 'не выбрана'}</span>
          <span className="block truncate font-mono text-[11px] text-mute">{value ? `${value}${chosen ? ` · ${sizeText(chosen.bytes)}` : ''}${missing ? ' · файла нет на диске' : ''}` : 'выбери из списка'}</span>
        </span>
        <span className={`text-mute ${open ? 'rotate-180' : ''}`}><IconChevronDown /></span>
      </button>
      {open && (
        <div className="mt-1.5 rounded-md border border-line p-2">
          <input
            type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: название, файл, слово-триггер" aria-label={`Поиск: ${param.label}`}
            className="field mb-2"
          />
          {list === null ? <p className="text-mute">Загружаю список LoRA…</p>
            : shown.length === 0 ? <p className="text-mute">{list.length === 0 ? 'На диске нет LoRA этого семейства.' : 'Ничего не нашлось.'}</p>
            : (
              <ul role="listbox" aria-label={param.label} className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                {shown.map((l) => (
                  <li key={l.name} role="option" aria-selected={l.name === value}>
                    <button
                      type="button" onClick={() => { onChange(l.name); setOpen(false); setQ('') }}
                      className={`w-full cursor-pointer rounded px-2 py-1.5 text-left ${l.name === value ? 'bg-press' : 'hover:bg-raise'}`}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate text-[13px]">{loraLabel(l)}</span>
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
        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Слова-триггеры">
          <span className="text-[12px] text-mute">дописать в подсказку:</span>
          {chosen.triggers.map((t) => <button key={t} type="button" onClick={() => onTrigger(t)} className="chip chip-sm">{t}</button>)}
        </div>
      )}
    </FormRow>
  )
}
