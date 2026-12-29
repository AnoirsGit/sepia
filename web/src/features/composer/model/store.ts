import { create } from 'zustand'
import type { Upload } from '@contract'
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
  partial: string[] // поставленное из недошедшего набора: повторное нажатие досылает только остальное
}

export const useJobStore = create<JobState>(() => ({ files: [], picks: {}, drafts: {}, compare: false, fine: false, note: null, error: null, sent: null, partial: [] }))
