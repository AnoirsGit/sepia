import { countWord } from './format'

/** Единицы для подписей «20 файлов × 4 модели = 80 шагов». Слова — как в docs/ui.md. */
export function eachWord(param: 'image' | 'video' | 'seed' | string, n: number): string {
  if (param === 'seed') return countWord(n, 'сид', 'сида', 'сидов')
  if (param === 'video') return countWord(n, 'ролик', 'ролика', 'роликов')
  return countWord(n, 'файл', 'файла', 'файлов')
}

export function varyWord(paramName: string, n: number): string {
  return paramName === 'model' ? countWord(n, 'модель', 'модели', 'моделей') : countWord(n, 'вариант', 'варианта', 'вариантов')
}
