import type { Pipeline } from '@contract'
import { carryFields } from './loras'
import type { Draft } from './request'

/**
 * Переключение варианта воркфлоу в полосе: файлы, подсказка и каждый параметр с тем же именем и типом остаются
 * (select — если такое значение есть у нового; model и lora — если подходят семейством и форматом), LoRA — те, что подходят семейству нового варианта. Стиль и
 * сравнение остаются, если новый вариант их знает; правки нод — нет: у другого графа другие ноды.
 */
export function carryVariant(from: Pipeline, to: Pipeline, d: Draft, familyOf: (name: string) => string | undefined): Draft {
  // Семейство LoRA-параметра — по списку с диска; файлы моделей (`familyOf` их не знает) — по догадке из имени.
  const { values, uploads } = carryFields(from, to, d, (prm, v) => (prm.type === 'lora' ? familyOf(v) : undefined))
  const loras = d.loras.filter((l) => familyOf(l.name) === to.lora?.family)
  const preset = d.preset && to.presets?.some((x) => x.id === d.preset) ? d.preset : null
  const vary = d.vary && (d.vary.param === 'preset' ? !!to.presets?.length : to.params.some((x) => x.name === d.vary!.param && x.compare)) ? d.vary : null
  return { ...d, values, uploads, preset, vary, loras, nodes: {} }
}
