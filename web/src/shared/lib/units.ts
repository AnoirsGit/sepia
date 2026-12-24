import { countWord } from './format'

/** Единицы для подписей «20 файлов × 4 модели = 80 шагов». Слова — как в docs/ui.md. */
export function eachWord(param: 'image' | 'video' | 'seed' | string, n: number): string {
  if (param === 'seed') return countWord(n, 'сид', 'сида', 'сидов')
  if (param === 'video') return countWord(n, 'ролик', 'ролика', 'роликов')
  if (param === 'text') return countWord(n, 'строка', 'строки', 'строк') // шаг 9б: шаг — строка текста
  return countWord(n, 'файл', 'файла', 'файлов')
}

export function varyWord(paramName: string, n: number): string {
  if (paramName === 'preset') return countWord(n, 'стиль', 'стиля', 'стилей')
  return paramName === 'model' ? countWord(n, 'модель', 'модели', 'моделей') : countWord(n, 'вариант', 'варианта', 'вариантов')
}

/** Что получилось в результате — по виду пайплайна: «2 ролика», «3 картинки», «1 файл». */
export function resultWord(kind: 'image' | 'video' | 'audio' | 'tool' | string | undefined, n: number): string {
  if (kind === 'video') return countWord(n, 'ролик', 'ролика', 'роликов')
  if (kind === 'audio') return countWord(n, 'запись', 'записи', 'записей')
  if (kind === 'tool') return countWord(n, 'файл', 'файла', 'файлов')
  return countWord(n, 'картинка', 'картинки', 'картинок')
}
