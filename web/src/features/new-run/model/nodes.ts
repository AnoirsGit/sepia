import type { NodeEdits, NodeGroup, NodeInput, NodeValue } from '@contract'

/** Правка этого входа или undefined. */
export const editOf = (edits: NodeEdits, i: Pick<NodeInput, 'nodeId' | 'input'>): NodeValue | undefined => edits[i.nodeId]?.[i.input]
/** Что сейчас в поле: правка, иначе значение из графа. */
export const valueOf = (edits: NodeEdits, i: NodeInput): NodeValue => editOf(edits, i) ?? i.value
export const isChanged = (edits: NodeEdits, i: NodeInput): boolean => { const e = editOf(edits, i); return e !== undefined && e !== i.value }

/** Записать правку; значение, равное графу, — это не правка, её убираем (в запрос уходит только отличающееся). */
export function setEdit(edits: NodeEdits, i: NodeInput, v: NodeValue): NodeEdits {
  if (v === i.value) return resetEdit(edits, i)
  return { ...edits, [i.nodeId]: { ...edits[i.nodeId], [i.input]: v } }
}
export function resetEdit(edits: NodeEdits, i: Pick<NodeInput, 'nodeId' | 'input'>): NodeEdits {
  const rest = { ...edits[i.nodeId] }
  delete rest[i.input]
  const out = { ...edits }
  if (Object.keys(rest).length) out[i.nodeId] = rest
  else delete out[i.nodeId]
  return out
}

export const countEdits = (edits: NodeEdits): number => Object.values(edits).reduce((s, e) => s + Object.keys(e).length, 0)

/** Сила LoRA — у неё есть переключатель «выключить» (сила 0). */
export const isStrength = (i: NodeInput): boolean => i.input.startsWith('strength')

/** Поиск по названию ноды, классу, имени входа и названию группы; пустая группа пропадает. */
export function filterGroups(groups: NodeGroup[], q: string): NodeGroup[] {
  const t = q.trim().toLowerCase()
  if (!t) return groups
  return groups
    .map((g) => (g.label.toLowerCase().includes(t) ? g : { ...g, inputs: g.inputs.filter((i) => [i.title, i.classType, i.input].some((s) => s.toLowerCase().includes(t))) }))
    .filter((g) => g.inputs.length > 0)
}

/** Значение «включить обратно» для LoRA, которую выключили: значение из графа, а если там уже 0 — единица. */
export const restoreStrength = (i: NodeInput): number => (typeof i.value === 'number' && i.value !== 0 ? i.value : 1)
