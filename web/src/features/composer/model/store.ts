import { create } from 'zustand'
import type { Run, Upload } from '@contract'
import { isDemo } from '@/shared/api'
import type { Draft } from '@/features/new-run/model/request'
import type { TaskPick } from '@/features/task-pick/model/pick'

/**
 * Задание, которое человек собирает. Лежит вне страницы нарочно: ушёл посмотреть «Работы» и вернулся — файлы и настройки
 * на месте. Какая задача выбрана — в адресе (`?task=`), здесь её нет: иначе «назад» в браузере не вело бы к списку задач.
 */
interface JobState {
  files: Upload[]
  picks: Record<string, TaskPick> // задача → её модели и галочки
  drafts: Record<string, Draft> // пайплайн → значения полей
  compare: boolean
  fine: boolean // «Настройки» раскрыты
  note: string | null
  error: string | null
  sent: string | null // последнее поставленное задание целиком — чтобы второе нажатие не выглядело первым
  made: Array<Pick<Run, 'id' | 'status'>> // прогоны этого задания: по ним видно, что стоит, что ждёт согласия, а что уже готово
  badSave: string | null // папка и имя, которые сервер не примет: с ними запускать не даём
  uploading: number // сколько порций файлов ещё едет на сервер: ушёл со страницы и вернулся — загрузка всё ещё идёт
  partial: string[] // поставленное из недошедшего набора: повторное нажатие досылает только остальное
}

// Обновил страницу — файлы на месте: они уже на сервере, и искать их на диске второй раз незачем. Только на эту вкладку:
// завтрашнее задание начинается с чистого листа. У подделки загруженное живёт до перезагрузки, там хранить нечего.
const KEY = 'sepia.job.files'
function kept(): Partial<JobState> {
  if (isDemo) return {}
  try { const list = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown; return Array.isArray(list) ? { files: list as Upload[] } : {} } catch { return {} }
}

export const useJobStore = create<JobState>(() => ({ files: [], picks: {}, drafts: {}, compare: false, fine: false, note: null, error: null, sent: null, made: [], badSave: null, uploading: 0, partial: [], ...kept() }))

if (!isDemo) useJobStore.subscribe((s, was) => {
  if (s.files === was.files) return
  try { sessionStorage.setItem(KEY, JSON.stringify(s.files)) } catch { /* хранилище закрыто или полно — просто не запомним */ }
})
