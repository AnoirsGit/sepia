import type { Pipeline } from '@contract'
import { carryFields } from './loras'
import { presetKeys, selectPreset, setPresetVary, type Draft } from './request'

/**
 * Смена модели или галочки в форме (раньше — варианта воркфлоу): черновик переезжает в другой пайплайн. Файлы,
 * подсказка и каждый параметр с тем же именем и типом остаются (select — если такое значение есть у нового; model и
 * lora — если подходят семейством и форматом), LoRA — те, что подходят семейству нового. Переезжает только то, что
 * выбрал человек: значение по умолчанию старого пайплайна и поля, которые заполнил стиль, — нет, у нового свои.
 * Стиль с тем же ключом у нового остаётся — со значениями нового; сравнение стилей — по тем, что у нового есть.
 * Правки нод — нет: у другого графа другие ноды.
 */
export function carryVariant(from: Pipeline, to: Pipeline, d: Draft, familyOf: (name: string) => string | undefined): Draft {
  const fromStyle = new Set(presetKeys(from, d))
  const own = Object.fromEntries(Object.entries(d.values).filter(([k, v]) => !fromStyle.has(k) && from.params.find((x) => x.name === k)?.default !== v))
  // Семейство LoRA-параметра — по списку с диска; файлы моделей (`familyOf` их не знает) — по догадке из имени.
  const { values, uploads } = carryFields(from, to, { ...d, values: own }, (prm, v) => (prm.type === 'lora' ? familyOf(v) : undefined))
  const loras = d.loras.filter((l) => familyOf(l.name) === to.lora?.family)
  const known = (id: string) => !!to.presets?.some((x) => x.id === id)
  let next: Draft = { ...d, values, uploads, preset: null, vary: null, loras, nodes: {} }
  if (d.vary?.param === 'preset') {
    const ids = d.vary.values.filter(known)
    next = ids.length > 1 ? setPresetVary(next, ids) : ids.length === 1 ? selectPreset(to, next, ids[0]!) : next
  } else {
    if (d.preset && known(d.preset)) next = selectPreset(to, next, d.preset)
    if (d.vary && to.params.some((x) => x.name === d.vary!.param && x.compare)) next = { ...next, vary: d.vary }
  }
  return next
}
