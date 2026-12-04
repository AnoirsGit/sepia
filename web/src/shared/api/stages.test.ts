import { describe, expect, it } from 'vitest'
import { stages } from './stages'

describe('stages', () => {
  it('после шага 4 живы: каталог, загрузка, оценка, имена, прогоны, результаты по файлу и «Стоп»', () => {
    const live = Object.entries(stages).filter(([, v]) => v.live).map(([k]) => k).sort()
    expect(live).toEqual(['createRun', 'getPipeline', 'getRun', 'gpu', 'health', 'listOutputDirs', 'listPipelines', 'listRuns', 'planOutputs', 'quote', 'recentRuns', 'resultsFor', 'starStep', 'hideRun', 'upload', 'zipUrl', 'listLoras', 'getNodes', 'listModels', 'setModelFamily', 'loraFamilies', 'setLoraFamily', 'uploadLora', 'fetchLora', 'comfyResults', 'comfyMeta', 'fsRoots', 'fsList', 'fsMkdir', 'fsThumbUrl', 'listPlaces', 'addPlace', 'deletePlace', 'executor', 'setDesired', 'setHold', 'comfyQueue', 'cancelRun'].sort())
  })
  it('у не живого метода есть шаг', () => {
    for (const v of Object.values(stages)) expect(v.stage).toBeDefined()
  })
})
