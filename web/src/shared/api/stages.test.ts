import { describe, expect, it } from 'vitest'
import { stages } from './stages'

describe('stages', () => {
  it('после шага 1 живы: каталог, загрузка, оценка, имена и прогоны', () => {
    const live = Object.entries(stages).filter(([, v]) => v.live).map(([k]) => k).sort()
    expect(live).toEqual(['createRun', 'getPipeline', 'getRun', 'gpu', 'health', 'listOutputDirs', 'listPipelines', 'listRuns', 'planOutputs', 'quote', 'upload'])
  })
  it('у не живого метода есть шаг', () => {
    for (const v of Object.values(stages)) expect(v.stage).toBeDefined()
  })
})
