import { useState } from 'react'
import type { Pipeline } from '@contract'
import { styleKey, type Covers } from '@/entities/task/lib/covers'
import { editValue, selectPreset, setPresetVary, type Draft } from '@/features/new-run/model/request'
import { countWord } from '@/shared/lib/format'
import { BeforeAfter } from '@/shared/ui/BeforeAfter'
import { IconBrush, IconCheck, IconChevronRight } from '@/shared/ui/icons'
import { SideWindow } from '@/shared/ui/SideWindow'
import { needsStyle, pickedStyles } from '../model/composer'

/**
 * Строка «Стиль» и окно с картинками за ней. Отметил один — будет он, отметил несколько — каждый файл пройдёт через
 * каждый: отдельного переключателя «сравнить» нет. Картинка на плитке — из своих прогонов; ещё не пробовал — вместо неё слова, что получится.
 */
export function StyleRow({ pipeline, draft, setDraft, covers }: { pipeline: Pipeline; draft: Draft; setDraft: (f: (d: Draft) => Draft) => void; covers: Covers }) {
  const [open, setOpen] = useState(false)
  const presets = pipeline.presets ?? []
  if (!presets.length) return null
  const picked = pickedStyles(draft)
  const prompt = pipeline.params.find((x) => x.name === 'prompt' && x.type === 'text')
  const own = !picked.length && !needsStyle(pipeline, draft)
  const text = String(draft.values.prompt ?? '')
  const cover = (id: string) => covers.styles[styleKey(pipeline.id, id)]
  // Ни одной картинки ещё нет — плитки низкие: десять пустых квадратов не говорят ничего.
  const pictures = presets.some((p) => cover(p.id))
  const one = picked.length === 1 ? cover(picked[0]!) : undefined

  const pick = (ids: string[]) => setDraft((d) => (ids.length > 1 ? setPresetVary(d, ids) : selectPreset(pipeline, { ...d, vary: d.vary?.param === 'preset' ? null : d.vary }, ids[0] ?? null)))
  // Порядок — как в описании пайплайна: от него зависит порядок шагов и столбцов.
  const toggle = (id: string) => pick(presets.map((p) => p.id).filter((x) => (x === id ? !picked.includes(id) : picked.includes(x))))

  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className="row">
        {one ? <BeforeAfter before={null} after={one.after} kind={one.kind} className="size-9 shrink-0 rounded-lg" /> : <span className="text-mute"><IconBrush size={18} /></span>}
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] leading-4 text-mute">Стиль</span>
          <span className="block truncate text-[14px] font-medium">
            {own ? 'Своими словами' : picked.length === 0 ? 'Выбрать' : picked.length === 1 ? presets.find((p) => p.id === picked[0])?.label : `${countWord(picked.length, 'стиль', 'стиля', 'стилей')} — сравнить`}
          </span>
          {(own || picked.length > 1) && <span className="block truncate text-[12px] leading-4 text-mute">{own ? text : picked.map((id) => presets.find((p) => p.id === id)?.label).join(', ')}</span>}
        </span>
        <span className="text-mute"><IconChevronRight size={14} /></span>
      </button>
      {open && (
        <SideWindow title="Стиль" wide onClose={() => setOpen(false)}
          footer={
            <>
              <span className="min-w-0 flex-1 text-[13px] text-mute">{picked.length > 1 ? `Каждый файл — в ${countWord(picked.length, 'стиле', 'стилях', 'стилях')}` : 'Можно отметить несколько и сравнить'}</span>
              {picked.length > 0 ? <button type="button" onClick={() => pick([])} className="btn btn-plain">Снять</button> : <button type="button" onClick={() => pick(presets.map((p) => p.id))} className="btn btn-plain">Отметить все</button>}
              <button type="button" onClick={() => setOpen(false)} className="btn">Готово</button>
            </>
          }>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Стили">
            {presets.map((p) => {
              const c = cover(p.id), sel = picked.includes(p.id)
              return (
                <li key={p.id} className="min-w-0">
                  <button type="button" aria-pressed={sel} title={p.hint} onClick={() => toggle(p.id)} className={`tile flex flex-col ${pictures ? 'aspect-square' : 'min-h-22'}`}>
                    {c && <BeforeAfter before={c.before} after={c.after} kind={c.kind} rest={0} className="size-full" />}
                    <span className={`block px-3 ${c ? 'absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent pb-2 pt-6 text-white' : 'py-2.5'}`}>
                      <span className={`block text-[13px] font-medium ${sel && !c ? 'pr-6' : ''}`}>{p.label}</span>
                      {!c && p.hint && <span className="mt-0.5 block text-[12px] leading-4 text-mute">{p.hint}</span>}
                    </span>
                    {sel && <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-accent text-accent-ink"><IconCheck size={12} /></span>}
                  </button>
                </li>
              )
            })}
          </ul>
          {prompt && picked.length < 2 && (
            <label className="mt-3 block px-1 pb-2">
              <span className="block pb-1.5 text-[13px]">Или своими словами <span className="text-mute">— лучше по-английски</span></span>
              <textarea rows={3} className="field" value={own || picked.length ? text : ''} placeholder={String(prompt.default ?? '')}
                // Пустой текст — это «ничего не сказано», а не пустая подсказка: возвращаем исходный, и кнопка снова просит стиль.
                onChange={(e) => { const v = e.target.value; setDraft((d) => editValue(pipeline, d, 'prompt', v.trim() ? v : String(prompt.default ?? ''))) }} />
              {picked.length === 1 && <span className="block pt-1 text-[12px] text-mute">Это слова выбранного стиля. Поправишь — будет твой вариант.</span>}
            </label>
          )}
        </SideWindow>
      )}
    </>
  )
}
