import { useState, type Dispatch, type SetStateAction } from 'react'
import type { NodeInput, Pipeline } from '@contract'
import { ruNumber } from '@/shared/lib/labels'
import { familyName, loraLabel } from '../model/loras'
import { modelLabel } from '../model/models'
import { countEdits, editOf, filterGroups, isChanged, isStrength, resetEdit, restoreStrength, setEdit, valueOf } from '../model/nodes'
import type { Draft } from '../model/request'
import { ALL, useFamilies, useLoras } from '../model/useLoras'
import { useModels } from '../model/useModels'
import { useNodes } from '../model/useNodes'

const ctl = 'min-h-9 min-w-0 rounded border border-line bg-bg px-2 text-ink'

/**
 * «Все ноды графа»: то, что в графе влияет на результат, по смыслу (модели, LoRA в графе, сэмплер, размер, промпты, видео),
 * а не по нодам. У каждого входа свой элемент: список, число с пределами, текст, переключатель. Изменённое подсвечено,
 * «сбросить» возвращает значение из графа. Входы, которые уже задаёт поле формы, не повторяются — только ссылка на него.
 * Свёрнуто по умолчанию; данные грузятся при первом открытии.
 */
export function NodesSection({ pipeline, draft, setDraft }: { pipeline: Pipeline; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>> }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [q, setQ] = useState('')
  const { data, error } = useNodes(pipeline.id, all, open)
  const families = useFamilies()
  const loras = useLoras(open ? ALL : undefined).list
  const diffusion = useModels(open ? 'diffusion' : undefined)
  const encoders = useModels(open ? 'text_encoder' : undefined)
  const vaes = useModels(open ? 'vae' : undefined)
  const edits = draft.nodes
  const changed = countEdits(edits)
  const labelOf = (name: string) => pipeline.params.find((p) => p.name === name)?.label ?? name
  const set = (i: NodeInput, v: NodeInput['value']) => setDraft((d) => ({ ...d, nodes: setEdit(d.nodes, i, v) }))
  const reset = (i: NodeInput) => setDraft((d) => ({ ...d, nodes: resetEdit(d.nodes, i) }))
  const groups = filterGroups(data?.groups ?? [], q)

  function control(i: NodeInput, groupId: string) {
    const v = valueOf(edits, i)
    const aria = `${i.title}: ${i.input}`
    if (i.kind) {
      const files = (i.kind === 'diffusion' ? diffusion : i.kind === 'text_encoder' ? encoders : vaes) ?? []
      const names = files.map((f) => f.name)
      const opts = names.includes(String(v)) ? names : [String(v), ...names]
      return (
        <select aria-label={aria} value={String(v)} onChange={(e) => set(i, e.target.value)} className={`${ctl} w-full`}>
          {opts.map((o) => { const f = files.find((x) => x.name === o); return <option key={o} value={o}>{f ? modelLabel(f, (id) => familyName(families, id)) : `${o} · файла нет на диске`}</option> })}
        </select>
      )
    }
    if (groupId === 'lora' && i.input === 'lora_name') {
      const files = loras ?? []
      const names = files.map((f) => f.name)
      const opts = names.includes(String(v)) ? names : [String(v), ...names]
      return (
        <select aria-label={aria} value={String(v)} onChange={(e) => set(i, e.target.value)} className={`${ctl} w-full`}>
          {opts.map((o) => { const f = files.find((x) => x.name === o); return <option key={o} value={o}>{f ? `${loraLabel(f)} · ${familyName(families, f.family)}` : o}</option> })}
        </select>
      )
    }
    if (isStrength(i) && typeof v === 'number') {
      const off = v === 0
      return (
        <div className="flex flex-wrap items-center gap-2">
          <input type="range" min={i.min ?? -2} max={i.max ?? 2} step={i.step ?? 0.05} value={v} aria-label={`${aria}, ползунок`} onChange={(e) => set(i, e.target.valueAsNumber)} className="min-w-24 flex-1 accent-[var(--accent)]" />
          <input type="number" min={i.min} max={i.max} step={i.step ?? 0.05} value={v} aria-label={`${aria}, числом`} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && set(i, e.target.valueAsNumber)} className={`${ctl} w-20 text-right`} />
          <label className="flex min-h-9 cursor-pointer items-center gap-1.5 text-mute">
            <input type="checkbox" checked={off} onChange={(e) => set(i, e.target.checked ? 0 : restoreStrength(i))} className="size-4 accent-[var(--accent)]" />
            выключить
          </label>
        </div>
      )
    }
    if (i.type === 'select') {
      const opts = i.options ?? []
      const all = opts.includes(String(v)) ? opts : [String(v), ...opts]
      return <select aria-label={aria} value={String(v)} onChange={(e) => set(i, e.target.value)} className={`${ctl} w-full`}>{all.map((o) => <option key={o} value={o}>{o}</option>)}</select>
    }
    if (i.type === 'int' || i.type === 'float') {
      return (
        <input type="number" aria-label={aria} min={i.min} max={i.max} step={i.step ?? (i.type === 'int' ? 1 : 0.01)} value={Number(v)}
          onChange={(e) => { const n = e.target.valueAsNumber; if (Number.isFinite(n)) set(i, i.type === 'int' ? Math.round(n) : n) }} className={`${ctl} w-32 text-right`} />
      )
    }
    if (i.type === 'bool') return <label className="flex min-h-9 cursor-pointer items-center gap-2"><input type="checkbox" aria-label={aria} checked={Boolean(v)} onChange={(e) => set(i, e.target.checked)} className="size-4 accent-[var(--accent)]" />{v ? 'да' : 'нет'}</label>
    return <textarea aria-label={aria} rows={groupId === 'prompts' ? 3 : 1} value={String(v)} onChange={(e) => set(i, e.target.value)} className={`${ctl} w-full py-1.5 font-sans`} />
  }

  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="rounded-md border border-line bg-panel p-3">
      <summary className="cursor-pointer font-medium">Все ноды графа{changed > 0 && <span className="ml-2 font-normal text-accent">изменено: {changed}</span>}</summary>
      {open && (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-[12px] text-mute">Только то, что влияет на результат. Меняется лишь то, что уже записано в графе: новых нод и связей это не добавляет.</p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти ноду или вход" aria-label="Поиск по нодам" className={`${ctl} min-w-0 flex-1 py-1.5`} />
            <button type="button" aria-pressed={all} onClick={() => setAll((v) => !v)} className="min-h-9 cursor-pointer rounded border border-line px-3 hover:bg-raise">{all ? 'скрыть остальное' : 'показать всё остальное'}</button>
            {changed > 0 && <button type="button" onClick={() => setDraft((d) => ({ ...d, nodes: {} }))} className="min-h-9 cursor-pointer rounded border border-line px-3 text-mute hover:bg-raise">сбросить всё</button>}
          </div>
          {error && <p role="alert" className="text-st-fail">{error}</p>}
          {!data && !error && <p className="text-mute">Читаю граф…</p>}
          {data && !data.typed && <p className="text-[12px] text-mute">ComfyUI не ответил: типы и варианты угаданы по значениям, часть входов недоступна для правки.</p>}
          {data && groups.length === 0 && <p className="text-mute">{q ? 'Ничего не нашлось.' : 'В этом графе нечего менять.'}</p>}
          {groups.map((g) => (
            <section key={g.id} aria-label={g.label}>
              <h4 className="mb-1 font-medium">{g.label}</h4>
              <ul className="flex flex-col gap-2">
                {g.inputs.map((i, n) => {
                  const prev = g.inputs[n - 1]
                  const changedHere = isChanged(edits, i)
                  const locked = !!i.curatedBy || (!i.typed && (g.id === 'other' || i.type === 'select' || (i.type === 'text' && g.id !== 'prompts')))
                  return (
                    <li key={`${i.nodeId}.${i.input}`} className={`rounded border p-2 ${changedHere ? 'border-accent bg-accent-soft' : 'border-line'}`}>
                      {(!prev || prev.nodeId !== i.nodeId) && <div className="mb-1 break-words text-[12px] text-mute"><span className="font-medium text-ink">{i.title}</span> · <span className="font-mono text-[11px]">{i.classType}</span></div>}
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="num text-[13px]">{i.input}</span>
                        {changedHere && <button type="button" onClick={() => reset(i)} className="min-h-9 cursor-pointer rounded px-2 text-accent hover:underline">сбросить{typeof i.value !== 'string' || i.value.length < 30 ? ` (${typeof i.value === 'number' ? ruNumber(i.value) : String(i.value)})` : ''}</button>}
                      </div>
                      {i.curatedBy ? <p className="text-[12px] text-mute">Это поле формы «{labelOf(i.curatedBy)}» — меняйте там. Сейчас в графе: <span className="break-all font-mono">{String(editOf(edits, i) ?? i.value)}</span></p>
                        : locked ? <p className="text-[12px] text-mute">Без ответа ComfyUI список вариантов неизвестен — менять нельзя. Сейчас: <span className="break-all font-mono">{String(i.value)}</span></p>
                        : control(i, g.id)}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </details>
  )
}
