import { describe, expect, it } from 'vitest'
import { stages } from './stages'

describe('stages', () => {
  it('после шага 3 живы: каталог, загрузка, оценка, имена, прогоны и результаты по файлу', () => {
    const live = Object.entries(stages).filter(([, v]) => v.live).map(([k]) => k).sort()
    expect(live).toEqual(['createRun', 'getPipeline', 'getRun', 'gpu', 'health', 'listOutputDirs', 'listPipelines', 'listRuns', 'planOutputs', 'quote', 'recentRuns', 'resultsFor', 'starStep', 'hideRun', 'upload', 'zipUrl', 'listLoras', 'getNodes', 'listModels', 'setModelFamily', 'loraFamilies', 'setLoraFamily', 'uploadLora', 'fetchLora', 'comfyResults', 'comfyMeta', 'fsRoots', 'fsList', 'fsMkdir', 'fsThumbUrl', 'listPlaces', 'addPlace', 'deletePlace', 'executor', 'setDesired', 'setHold', 'comfyQueue'].sort())
  })
  it('у не живого метода есть шаг', () => {
    for (const v of Object.values(stages)) expect(v.stage).toBeDefined()
  })
})
