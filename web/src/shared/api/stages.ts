import type { Api } from '@contract'

/**
 * ЕДИНСТВЕННОЕ место, где решается, что на сервере уже живое.
 *
 * Как пользоваться: шаг пути (docs/roadmap.md) сделан → найди его строки ниже и поменяй `live: false` на
 * `live: true`. При VITE_API=http этот метод пойдёт на настоящий сервер (http.ts), кнопка потеряет метку
 * «шаг N» и перестанет быть выключенной. Больше ничего менять не надо.
 *
 * `stage` — на каком шаге метод оживает; по нему рисуется метка «шаг N» у кнопок.
 */
export type Stage = 0 | 1 | '1б' | '1д' | 2 | 3 | 4 | 5 | 6 | '6в'

export const stages: Record<keyof Api, { live: boolean; stage: Stage }> = {
  health: { live: true, stage: 0 },
  gpu: { live: true, stage: 0 },
  // Шаг 3: исполнитель и «Карта» — строка executors и снимок очереди, которые пишет sepia-gate.
  executor: { live: true, stage: 3 },
  setDesired: { live: true, stage: 3 },
  setHold: { live: true, stage: 3 },
  comfyQueue: { live: true, stage: 3 },
  listPipelines: { live: true, stage: 0 },
  getPipeline: { live: true, stage: 0 },
  // Шаг 6в: каталог «задача × модель» — та же функция shared/tasks.ts, что у формы; сервер добавляет файлы с диска.
  listTasks: { live: true, stage: '6в' },
  upload: { live: true, stage: 0 },
  // Оценка работает с шага 0 по `estSeconds` из описания; «по своей истории» придёт на шаге 5.
  quote: { live: true, stage: 0 },
  // Папки и имена результатов сервер считает уже сейчас; сравнение по файлу появится вместе с настоящими результатами (1б).
  listOutputDirs: { live: true, stage: 0 },
  planOutputs: { live: true, stage: 0 },
  // Проводник по корням (шаг 1д): всё на сервере.
  fsRoots: { live: true, stage: '1д' },
  fsList: { live: true, stage: '1д' },
  fsMkdir: { live: true, stage: '1д' },
  fsThumbUrl: { live: true, stage: '1д' },
  // Результаты ComfyUI в ленте (дизайн 02.12, п. 7): корень comfy только для чтения.
  comfyResults: { live: true, stage: 6 },
  comfyMeta: { live: true, stage: 6 },
  listPlaces: { live: true, stage: '1д' },
  addPlace: { live: true, stage: '1д' },
  deletePlace: { live: true, stage: '1д' },
  resultsFor: { live: true, stage: '1б' },
  // Лента: один ответ со всеми шагами (GET /runs/recent).
  recentRuns: { live: true, stage: '1б' },
  listLoras: { live: true, stage: '1б' },
  getNodes: { live: true, stage: '1б' },
  listModels: { live: true, stage: '1б' },
  setModelFamily: { live: true, stage: '1б' },
  loraFamilies: { live: true, stage: '1б' },
  setLoraFamily: { live: true, stage: '1б' },
  uploadLora: { live: true, stage: '1б' },
  fetchLora: { live: true, stage: '1б' },
  starStep: { live: true, stage: '1б' },
  hideRun: { live: true, stage: '1б' },
  zipUrl: { live: true, stage: '1б' },
  createRun: { live: true, stage: 1 },
  listRuns: { live: true, stage: 1 },
  getRun: { live: true, stage: 1 },
  cancelRun: { live: true, stage: 4 },
  // Шаг 5: согласие на цену — одноразовое, со сроком, привязано к отпечатку запуска.
  approveRun: { live: true, stage: 5 },
  // Шаг 6: журнал — исходы, числа урока 06, сбои по видам из закрытого списка.
  journal: { live: true, stage: 6 },
  // Ролики видеолинии: не шаг пути, а экран к video/ — живой сразу. Метка этапа не показывается, пока live.
  listVideos: { live: true, stage: 6 },
  videoCheck: { live: true, stage: 6 },
  videoUrl: { live: true, stage: 6 },
  // Шаг 4б: поток событий с сервера — после обрыва продолжает с номера последнего полученного события.
  subscribe: { live: true, stage: 4 },
}

/** Экраны без своего метода в `Api`. Сравнение по прогону — с картинками карты (1б). */
export const screenStages = { compareRun: '1б' as Stage }

export type ApiMode = 'mock' | 'http'
export const apiMode: ApiMode = import.meta.env.VITE_API === 'http' ? 'http' : 'mock'

/** Живо ли на сервере и что писать на метке. */
export function stageInfo(method: keyof Api): { live: boolean; locked: boolean; label: string | null } {
  const s = stages[method]
  return {
    live: s.live,
    // Выключаем кнопку только против настоящего сервера: на подделке всё работает.
    locked: apiMode === 'http' && !s.live,
    label: s.live ? null : `шаг ${s.stage}`,
  }
}

/** Идёт ли хоть что-то на подделке: тогда сверху полоса «демо-данные». */
// «Демо-данные» — только если на экране есть то, что правда с подделки. Кнопки «Стоп» и «согласие» данных не показывают,
// поэтому полоса в рабочей сборке (VITE_API=http) исчезает, пока все методы, отдающие данные, живые.
const DATA_METHODS: Array<keyof Api> = ['gpu', 'executor', 'comfyQueue', 'listPipelines', 'getPipeline', 'listRuns', 'getRun', 'recentRuns', 'resultsFor', 'listOutputDirs']
export const isDemo: boolean = apiMode === 'mock' || DATA_METHODS.some((m) => !stages[m].live)
