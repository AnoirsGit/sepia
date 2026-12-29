import { describe, expect, it } from 'vitest'
import type { Journal } from '@contract'
import { incidentRows, summaryTiles } from './summary'

const base: Journal = {
  days: 7, runs: { total: 6, succeeded: 3, failed: 1, cancelled: 1, open: 1 }, doneShare: 0.6, counted: 5,
  gpuSeconds: 45, costPerDone: 15, timeToDone: { p50: 60, p95: 200, n: 3 }, asked: 1, resubmitted: 1,
  failures: [], incidents: { comfyDown: 1, reclaimed: 1, stopped: 1, overBudget: 1 }, pipelines: [],
}

describe('summaryTiles', () => {
  it('доля — с тем, из скольких; цена — вместе с браком; время — серединой и хвостом', () => {
    const tiles = Object.fromEntries(summaryTiles(base).map((r) => [r.what, r]))
    expect(tiles['Прогонов']).toMatchObject({ value: '6', note: 'готово 3 · упало 1 · остановлено 1 · идут или ждут 1' })
    expect(tiles['Дошли до конца']).toMatchObject({ value: '60%', note: expect.stringContaining('3 из 5') })
    expect(tiles['Видеокарта работала']).toMatchObject({ value: '45 с', note: expect.stringContaining('15 с на каждый готовый') })
    expect(tiles['Ждать готового']).toMatchObject({ value: '1 мин', note: expect.stringContaining('3 мин 20 с') })
  })
  it('готовых ещё нет: прочерки и слова, а не NaN', () => {
    const none = { ...base, runs: { total: 1, succeeded: 0, failed: 0, cancelled: 0, open: 1 }, doneShare: null, counted: 0, gpuSeconds: 0, costPerDone: null, timeToDone: null }
    const tiles = summaryTiles(none)
    expect(JSON.stringify(tiles)).not.toMatch(/NaN|undefined|Infinity|null/)
    expect(tiles.find((r) => r.what === 'Дошли до конца')!.value).toBe('—')
    expect(tiles[0]!.note).toBe('идут или ждут 1') // нули не перечисляем
  })
})

describe('incidentRows', () => {
  it('только то, что было: строка с нулём — шум', () => {
    const calm = { ...base, asked: 0, resubmitted: 0, incidents: { comfyDown: 0, reclaimed: 2, stopped: 1, overBudget: 0 } }
    expect(incidentRows(calm)).toEqual([{ what: expect.stringContaining('с того же шага'), count: '2 прогона' }])
  })
  it('вопросы к человеку не считаем дважды: дорогие отдельно, неизвестный исход отдельно', () => {
    const rows = incidentRows({ ...base, asked: 3, incidents: { ...base.incidents, overBudget: 1 } })
    expect(rows.filter((r) => r.what.includes('спросила')).map((r) => r.count)).toEqual(['1 прогон', '2 прогона'])
  })
  it('повторная отправка считается шагами', () => expect(incidentRows(base).find((r) => r.what.includes('ещё раз'))!.count).toBe('1 шаг'))
})
