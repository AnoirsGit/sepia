import type { Pipeline, Run } from '@contract'
import { formatDuration, countWord } from '@/shared/lib/format'
import { itemLabel, ruNumber, variantLabel } from '@/shared/lib/labels'

export interface Setting { label: string; value: string }

const bare = (path: string) => (path.split('/').pop() ?? path).replace(/\.(safetensors|pth|pt|ckpt|gguf)$/i, '')

/** С чем запускали прогон — строками «подпись, значение». Подписи берутся из описания пайплайна, чего не задавали, того нет. */
export function runSettings(run: Run, pipeline: Pipeline | undefined): Setting[] {
  const out: Setting[] = [{ label: 'Пайплайн', value: pipeline?.title ?? run.pipelineId }]
  const put = (label: string, value: string) => { if (value) out.push({ label, value }) }
  const paramOf = (name: string) => pipeline?.params.find((x) => x.name === name)
  const labelOf = (name: string) => (name === 'preset' ? 'Стиль' : paramOf(name)?.label ?? name)
  const valueOf = (name: string, v: string | number): string => {
    const p = paramOf(name)
    if (p?.json) return `JSON, ${countWord(String(v).length, 'знак', 'знака', 'знаков')}`
    if (p?.type === 'image' || p?.type === 'video') return itemLabel(run.itemNames, v)
    if (p?.type === 'lora') return bare(String(v))
    return typeof v === 'number' ? ruNumber(v) : variantLabel(v, pipeline?.presets)
  }

  const each = pipeline?.each ? paramOf(pipeline.each.param) : undefined
  if (run.items.length) {
    const word = each?.type === 'seed' ? 'Сиды' : each?.type === 'text' ? 'Строки' : 'Файлы'
    put(word, run.items.map((x) => itemLabel(run.itemNames, x)).join(each?.type === 'text' ? '; ' : ', '))
  }
  for (const [name, v] of Object.entries(run.params)) put(labelOf(name), valueOf(name, v))
  if (run.vary) put(`${labelOf(run.vary.param)}, сравнение`, run.vary.values.map((v) => valueOf(run.vary!.param, v)).join('; '))
  put('LoRA', (run.loras ?? []).map((l) => `${bare(l.name)} ${ruNumber(l.strength)}`).join(', '))
  const edits = Object.values(run.nodes ?? {}).reduce((n, e) => n + Object.keys(e).length, 0)
  put('Изменено в нодах', edits ? String(edits) : '')
  put('Программа', run.command?.argv.join(' ') ?? '')
  put('Папка', run.save?.dir ?? '')
  put('Имя файла', run.save?.pattern ?? '')
  put('Лимит цены', `${formatDuration(run.budgetCredits)} карты`)
  put('Отдых карты', run.pauseSeconds > 0 ? formatDuration(run.pauseSeconds) : '')
  return out
}
