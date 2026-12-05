import { describe, expect, it } from 'vitest'
import type { Journal } from '@contract'
import { summaryRows } from './summary'

const base: Journal = {
  days: 7, runs: { total: 6, succeeded: 3, failed: 1, cancelled: 1, open: 1 }, doneShare: 0.6, counted: 5,
  gpuSeconds: 45, costPerDone: 15, timeToDone: { p50: 60, p95: 200, n: 3 }, asked: 1, resubmitted: 1,
  failures: [], incidents: { comfyDown: 1, reclaimed: 1, stopped: 1, overBudget: 1 }, pipelines: [],
}

describe('summaryRows', () => {
  it('доля — с тем, из скольких; цена — вместе с браком; время — серединой и хвостом', () => {
    const rows = Object.fromEntries(summaryRows(base).map((r) => [r.what, r]))
    expect(rows['Доля выполненных']).toMatchObject({ value: '60%', note: expect.stringContaining('3 из 5') })
    expect(rows['Карта']).toMatchObject({ value: '45 с', note: expect.stringContaining('15 с на выполненный') })
    expect(rows['Время до «готово»']).toMatchObject({ value: '1 мин', note: expect.stringContaining('3 мин 20 с') })
  })
  it('пустой период: прочерки и слова, а не NaN', () => {
    const empty = { ...base, runs: { total: 0, succeeded: 0, failed: 0, cancelled: 0, open: 0 }, doneShare: null, counted: 0, gpuSeconds: 0, costPerDone: null, timeToDone: null, asked: 0, resubmitted: 0 }
    const text = JSON.stringify(summaryRows(empty))
    expect(text).not.toMatch(/NaN|undefined|Infinity/)
    expect(summaryRows(empty).find((r) => r.what === 'Доля выполненных')!.value).toBe('—')
  })
})
