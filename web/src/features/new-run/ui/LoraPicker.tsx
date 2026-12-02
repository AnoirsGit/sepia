import { useEffect, useMemo, useRef, useState } from 'react'
import type { LoraFile, Pipeline } from '@contract'
import { errorText, useUploadProgress, api } from '@/shared/api'
import { familyName, loraLabel, checkLoraFile, looksLikeLoraLink, pipelinesForFamily, sizeText, sourceText } from '../model/loras'
import { ALL, useFamilies, useLoraStore, useLoras } from '../model/useLoras'

const selectCls = 'min-h-9 rounded border border-line bg-bg px-2 text-ink'

/**
 * Окно выбора LoRA: вкладки семейств («Krea 2 · Qwen · Все», сперва — семейство пайплайна), поиск, у каждой строки
 * значок семейства, откуда оно известно и выбор семейства вручную. LoRA чужого семейства не добавляется в этот
 * пайплайн: рядом кнопка «Открыть в …» (черновик переезжает на подходящий пайплайн).
 * «Добавить свою» — файлом (.safetensors, с полосой хода) или ссылкой (Hugging Face / Civitai), с выбором семейства.
 */
export function LoraPicker({ pipeline, pipelines, chosen, onPick, onSwitch, onClose }: {
  pipeline: Pipeline; pipelines: Pipeline[]; chosen: string[]; onPick: (f: LoraFile) => void
  onSwitch?: (to: Pipeline, f: LoraFile) => void; onClose: () => void
}) {
  const own = pipeline.lora!.family
  const families = useFamilies()
  const [tab, setTab] = useState(own)
  const { list, pending } = useLoras(tab)
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [newFamily, setNewFamily] = useState(own)
  const [link, setLink] = useState('')
  const [msg, setMsg] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const pct = useUploadProgress((s) => s.pct)
  const input = useRef<HTMLInputElement>(null)
  const dlg = useRef<HTMLDivElement>(null)

  useEffect(() => {
    dlg.current?.focus()
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (list ?? []).filter((l) => !t || loraLabel(l).toLowerCase().includes(t) || l.name.toLowerCase().includes(t) || l.triggers.some((x) => x.toLowerCase().includes(t)))
  }, [list, q])

  async function upload(file: File | undefined) {
    if (!file) return
    const why = checkLoraFile(file.name)
    if (why) { setMsg({ tone: 'error', text: why }); return }
    setBusy(true); setMsg(null)
    try {
      const f = await api.uploadLora(file, file.name, newFamily)
      await Promise.all(Object.keys(useLoraStore.getState().lists).map((k) => useLoraStore.getState().load(k)))
      setMsg({ tone: 'info', text: `Добавлено: ${loraLabel(f)} (${familyName(families, f.family)}).` })
    } catch (e) { setMsg({ tone: 'error', text: errorText(e) }) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }

  async function download() {
    if (!looksLikeLoraLink(link)) { setMsg({ tone: 'error', text: 'Ссылка должна вести на Hugging Face или Civitai.' }); return }
    setBusy(true); setMsg(null)
    try {
      await useLoraStore.getState().fetch(link.trim(), newFamily)
      setLink(''); setMsg({ tone: 'info', text: 'Скачиваю. Файл появится в списке сам — окно можно закрыть.' })
    } catch (e) { setMsg({ tone: 'error', text: errorText(e) }) } finally { setBusy(false) }
  }

  async function changeFamily(l: LoraFile, value: string) {
    setMsg(null)
    try { await useLoraStore.getState().setFamily(l.name, value === '' ? null : value) } catch (e) { setMsg({ tone: 'error', text: errorText(e) }) }
  }

  const tabs = [...families.map((f) => ({ id: f.id, label: f.label })).sort((a, b) => Number(b.id === own) - Number(a.id === own)), { id: ALL, label: 'Все' }]

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-3" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dlg} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Выбор LoRA" className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-lg border border-line bg-panel shadow-xl outline-none">
        <div className="flex items-center gap-2 border-b border-line p-3">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти по названию, файлу или слову-триггеру" aria-label="Поиск LoRA" className="min-h-9 min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1.5 text-ink placeholder:text-mute" autoFocus />
          <button type="button" onClick={onClose} aria-label="Закрыть" className="min-h-9 cursor-pointer rounded border border-line px-3 hover:bg-raise">Закрыть</button>
        </div>
        <div role="tablist" aria-label="Семейство" className="flex flex-wrap gap-1 border-b border-line px-3 py-2">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={`min-h-9 cursor-pointer rounded-full border px-3 ${tab === t.id ? 'border-accent bg-accent-soft text-accent' : 'border-line hover:bg-raise'}`}>{t.label}</button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {pending.map((p) => (
            <div key={p.name} className="mb-1 rounded border border-dashed border-line p-2 text-[13px]">
              <span className={p.failed ? 'text-st-fail' : 'animate-pulse text-mute'}>{p.failed ?? 'качается…'}</span>
              <span className="ml-2 break-all font-mono text-[11px] text-mute">{p.name}</span>
            </div>
          ))}
          {list === null ? <p className="p-2 text-mute">Загружаю список…</p>
            : shown.length === 0 ? <p className="p-2 text-mute">{q ? 'Ничего не нашлось.' : 'В этом семействе пока нет LoRA — добавь свою ниже.'}</p>
            : (
              <ul className="flex flex-col gap-1">
                {shown.map((l) => {
                  const has = chosen.includes(l.name)
                  const fits = l.family === own
                  const targets = pipelinesForFamily(pipelines, l.family).filter((p) => p.id !== pipeline.id)
                  return (
                    <li key={l.name} className="rounded border border-line p-2">
                      <button type="button" disabled={has || !fits} onClick={() => { onPick(l); onClose() }} className="block w-full cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-60">
                        <span className="flex items-baseline justify-between gap-2"><span className="font-medium">{loraLabel(l)}</span><span className="shrink-0 text-[12px] text-mute">{sizeText(l.bytes)}{has ? ' · уже добавлена' : ''}</span></span>
                        <span className="block break-all font-mono text-[11px] text-mute">{l.name}</span>
                        {l.triggers.length > 0 && <span className="mt-1 flex flex-wrap gap-1">{l.triggers.map((t) => <span key={t} className="rounded-full border border-line px-2 text-[11px] text-mute">{t}</span>)}</span>}
                      </button>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="rounded-full border border-line px-2 py-0.5" title={sourceText(l.familySource)}>{familyName(families, l.family)}</span>
                        <span className="text-mute">{sourceText(l.familySource)}</span>
                        <label className="ml-auto flex items-center gap-1 text-mute">
                          семейство
                          <select value={l.familySource === 'manual' ? l.family : ''} onChange={(e) => void changeFamily(l, e.target.value)} aria-label={`Семейство: ${loraLabel(l)}`} className={selectCls}>
                            <option value="">{l.familySource === 'manual' ? 'как в файле / по папке' : `${familyName(families, l.family)} (авто)`}</option>
                            {families.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                          </select>
                        </label>
                      </div>
                      {!fits && (
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                          <span className="text-mute">для {familyName(families, l.family)} — к {familyName(families, own)} не подойдёт</span>
                          {onSwitch && targets.map((p) => (
                            <button key={p.id} type="button" onClick={() => { onSwitch(p, l); onClose() }} className="min-h-9 cursor-pointer rounded border border-accent px-3 text-accent hover:bg-accent-soft">Открыть в {p.title}</button>
                          ))}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
        </div>

        <div className="border-t border-line p-3">
          <button type="button" aria-expanded={adding} onClick={() => setAdding((v) => !v)} className="cursor-pointer font-medium text-accent hover:underline">{adding ? '− Добавить свою' : '+ Добавить свою'}</button>
          {adding && (
            <div className="mt-2 flex flex-col gap-3">
              <label className="flex items-center gap-2">
                Семейство
                <select value={newFamily} onChange={(e) => setNewFamily(e.target.value)} aria-label="Семейство новой LoRA" className={selectCls}>
                  {families.length === 0 && <option value={own}>{own}</option>}
                  {families.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </label>
              <div>
                <input ref={input} type="file" accept=".safetensors" className="sr-only" aria-label="Файл LoRA" onChange={(e) => void upload(e.target.files?.[0])} />
                <button type="button" disabled={busy} onClick={() => input.current?.click()} className="min-h-9 cursor-pointer rounded border border-line px-3 hover:bg-raise disabled:opacity-50">Выбрать файл .safetensors</button>
                <p className="mt-1 text-[12px] text-mute">Только .safetensors: файлы .ckpt и .pt при загрузке могут выполнить чужой код.</p>
                {pct !== null && (
                  <div className="mt-2 flex items-center gap-2" aria-live="polite">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-raise" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} /></div>
                    <span className="num text-[12px] text-mute">{pct}%</span>
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Ссылка с Hugging Face или Civitai" aria-label="Ссылка на LoRA" className="min-h-9 min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1.5 text-ink placeholder:text-mute" />
                <button type="button" disabled={busy || !link.trim()} onClick={() => void download()} className="min-h-9 cursor-pointer rounded border border-accent px-3 text-accent hover:bg-accent-soft disabled:opacity-50">Скачать</button>
              </div>
            </div>
          )}
          {msg && <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`mt-2 text-[13px] ${msg.tone === 'error' ? 'text-st-fail' : 'text-st-ok'}`}>{msg.text}</p>}
        </div>
      </div>
    </div>
  )
}
