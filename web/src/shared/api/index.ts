import type { Api } from '@contract'
import { apiMode, stages } from './stages'
import { createMockApi } from './mock'
import { createHttpApi } from './http'

export { apiMode, isDemo, stageInfo, stages, screenStages } from './stages'
export { ApiFail, errorText } from './errors'
export { useUploadProgress } from './uploadProgress'
// Бюджет по умолчанию, 300 кредитов (5 мин карты). Настоящее значение придёт с сервера настройкой на шаге 5.
export { DEFAULT_BUDGET } from './mock'

// В браузере подделка идёт сама: шаг раз в секунду и редкий обрыв потока — чтобы экран было на что смотреть.
const mock = createMockApi({ autoTickMs: 1000, dropEveryMs: 45_000 })
const http = createHttpApi()

/**
 * Единственный `api`, которым пользуются экраны. Метод идёт на настоящий сервер, только если
 * VITE_API=http И в stages.ts он помечен live; иначе — на подделку. Выбор каждый раз, а не при старте,
 * чтобы правка одной строки в stages.ts была всем, что нужно сделать.
 */
const pick = <K extends keyof Api>(k: K): Api => (apiMode === 'http' && stages[k].live ? http : mock)

/**
 * Откуда взять оригинал по имени загруженного файла. На сервере это GET /files/uploads/:name (контракт),
 * на подделке — адрес из браузера или демо-папки. Нужен окну сравнения по прогону.
 */
export const originalUrl = (name: string): string =>
  name.startsWith('fs:') ? fsOriginalUrl(name) :
  apiMode === 'http' && stages.upload.live ? `/api/files/uploads/${encodeURIComponent(name)}` : mock.originalUrl(name)

/** Оригинал входа с ПК (`fs:<корень>/<путь>`): на сервере сам файл, на подделке — картинка из демо-папки. */
function fsOriginalUrl(name: string): string {
  const [root, ...rest] = name.slice(3).split('/')
  const path = rest.join('/')
  return apiMode === 'http' && stages.fsThumbUrl.live ? `/api/fs/file?${new URLSearchParams({ root: root ?? '', path })}` : mock.fsThumbUrl(root ?? '', path)
}

export const api: Api = {
  health: () => pick('health').health(),
  gpu: () => pick('gpu').gpu(),
  executor: () => pick('executor').executor(),
  setDesired: (d) => pick('setDesired').setDesired(d),
  setHold: (u) => pick('setHold').setHold(u),
  comfyQueue: () => pick('comfyQueue').comfyQueue(),
  listPipelines: () => pick('listPipelines').listPipelines(),
  getPipeline: (id) => pick('getPipeline').getPipeline(id),
  listTasks: () => pick('listTasks').listTasks(),
  upload: (f, n) => pick('upload').upload(f, n),
  quote: (r) => pick('quote').quote(r),
  listOutputDirs: () => pick('listOutputDirs').listOutputDirs(),
  planOutputs: (r) => pick('planOutputs').planOutputs(r),
  comfyResults: (l, b) => pick('comfyResults').comfyResults(l, b),
  comfyMeta: (i) => pick('comfyMeta').comfyMeta(i),
  fsRoots: () => pick('fsRoots').fsRoots(),
  fsList: (r, p, s) => pick('fsList').fsList(r, p, s),
  fsMkdir: (r, p) => pick('fsMkdir').fsMkdir(r, p),
  fsThumbUrl: (r, p) => pick('fsThumbUrl').fsThumbUrl(r, p),
  listPlaces: () => pick('listPlaces').listPlaces(),
  addPlace: (r, p, l) => pick('addPlace').addPlace(r, p, l),
  deletePlace: (id) => pick('deletePlace').deletePlace(id),
  resultsFor: (i) => pick('resultsFor').resultsFor(i),
  createRun: (r) => pick('createRun').createRun(r),
  listRuns: () => pick('listRuns').listRuns(),
  recentRuns: (n) => pick('recentRuns').recentRuns(n),
  listLoras: (f) => pick('listLoras').listLoras(f),
  getNodes: (id, all) => pick('getNodes').getNodes(id, all),
  listModels: (k, f) => pick('listModels').listModels(k, f),
  setModelFamily: (k, n, f) => pick('setModelFamily').setModelFamily(k, n, f),
  loraFamilies: () => pick('loraFamilies').loraFamilies(),
  setLoraFamily: (n, f) => pick('setLoraFamily').setLoraFamily(n, f),
  uploadLora: (b, n, f) => pick('uploadLora').uploadLora(b, n, f),
  fetchLora: (u, f) => pick('fetchLora').fetchLora(u, f),
  starStep: (r, s, v) => pick('starStep').starStep(r, s, v),
  hideRun: (r) => pick('hideRun').hideRun(r),
  zipUrl: (r, s) => pick('zipUrl').zipUrl(r, s),
  getRun: (id) => pick('getRun').getRun(id),
  cancelRun: (id) => pick('cancelRun').cancelRun(id),
  approveRun: (id, h) => pick('approveRun').approveRun(id, h),
  journal: (d) => pick('journal').journal(d),
  listVideos: () => pick('listVideos').listVideos(),
  videoCheck: (id) => pick('videoCheck').videoCheck(id),
  videoUrl: (id) => pick('videoUrl').videoUrl(id),
  subscribe: (id, after, cb, st) => pick('subscribe').subscribe(id, after, cb, st),
}
