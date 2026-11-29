import { describe, expect, it } from 'vitest'
import { stages } from './stages'

describe('stages', () => {
  it('сегодня живы ровно health, gpu, пайплайны, upload, quote, папки и план имён', () => {
    const live = Object.entries(stages).filter(([, v]) => v.live).map(([k]) => k).sort()
    expect(live).toEqual(['getPipeline', 'gpu', 'health', 'listOutputDirs', 'listPipelines', 'planOutputs', 'quote', 'upload'])
  })
  it('у не живого метода есть шаг', () => {
    for (const v of Object.values(stages)) expect(v.stage).toBeDefined()
  })
})
