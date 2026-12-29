import type { Pipeline, PipelineParam, Task, Upload } from '@contract'
import { capacity, mediaParam } from '@/entities/pipeline/lib/media'
import { ABOUT } from '@/entities/task/lib/about'
import { offerFor } from '@/entities/task/lib/offer'
import { mergePicked } from '@/features/fs-browser/model/paths'
import { countWord } from '@/shared/lib/format'

type Kind = 'image' | 'video'
const NEED: Record<Kind, string> = { image: 'нужна картинка', video: 'нужно видео' }
const HAVE: Record<Kind, string> = { image: 'картинка', video: 'видео' }
const FIRST = ['', '', 'двух', 'трёх', 'четырёх']

/**
 * Какие из лежащих файлов возьмёт этот пайплайн. Лишнее не выбрасывается, а остаётся лежать: сменил задачу обратно —
 * файлы на месте. `note` говорит, почему взято не всё, — молча пропавший файл и есть «непонятно».
 */
export function fitFiles(p: Pipeline | undefined, files: Upload[]): { used: Upload[]; note: string | null } {
  const want = p && mediaParam(p)?.type as Kind | undefined
  const have = files[0]?.kind
  if (!p || !want || !have) return { used: [], note: null }
  if (want !== have) return { used: [], note: `Здесь ${NEED[want]}, а лежит ${HAVE[have]}.` }
  const max = capacity(p)
  if (files.length <= max) return { used: files, note: null }
  const note = max === 1
    ? `Берёт только один файл — первый из ${FIRST[files.length] ?? files.length}.`
    : `Берёт не больше ${countWord(max, 'файла', 'файлов', 'файлов')} — первые ${max} из ${files.length}.`
  return { used: files.slice(0, max), note }
}

/** Добавить файлы. Другой вид заменяет прежний: человек бросил видео — значит, теперь он про видео. */
export function addFiles(have: Upload[], got: Upload[]): { files: Upload[]; note: string | null; error: string | null } {
  if (!got.length) return { files: have, note: null, error: null }
  const kind = got[0]!.kind
  if (got.some((u) => u.kind !== kind)) return { files: have, note: null, error: 'Здесь и картинки, и видео. Брось что-то одно: вместе они не считаются.' }
  if (have.length && have[0]!.kind !== kind) return { files: mergePicked([], got).list, note: `${kind === 'video' ? 'Картинки' : 'Видео'} убрал: картинки и видео вместе не считаются.`, error: null }
  return { files: mergePicked(have, got).list, note: null, error: null }
}

/** Что не загрузилось и почему. Причина обычно одна на всех — её и говорим, а файлы называем: первые три, остальные числом. */
export function lostFiles(bad: Array<{ name: string; why: string }>): string | null {
  if (!bad.length) return null
  const names = bad.slice(0, 3).map((b) => `«${b.name}»`).join(', ')
  const rest = bad.length > 3 ? ` и ещё ${bad.length - 3}` : ''
  return `${bad.length === 1 ? 'Не загрузился' : 'Не загрузились'} ${names}${rest}. ${[...new Set(bad.map((b) => b.why))].join(' ')}`
}

/**
 * Куда идти, когда появились файлы. Задача их берёт — остаёмся. Не берёт — в парную с тем же глаголом («Увеличить» есть
 * и у фото, и у видео). Для таких файлов задача всего одна — она и есть ответ. Иначе null: пусть человек выберет из списка.
 */
export function taskForFiles(tasks: Task[], pipelines: Pipeline[], current: string | null, kind: Kind): string | null {
  const fit = offerFor(tasks, pipelines, kind, 1).filter((t) => t.id !== 'other')
  if (fit.some((t) => t.id === current)) return current
  const now = tasks.find((t) => t.id === current)
  const twin = now && fit.find((t) => ABOUT[t.id].verb === ABOUT[now.id].verb)
  return twin?.id ?? (fit.length === 1 ? fit[0]!.id : null)
}

/**
 * Поля, без которых задание не задание: стоят в панели сразу, а не в «Настройках». Это обязательные, а у пайплайна без
 * стилей — ещё и описание словами: с текстом по умолчанию он нарисует не то, что просили. Файлы и модель — отдельными строками.
 */
export function mainFields(p: Pipeline): PipelineParam[] {
  return p.params.filter((x) => x.type !== 'image' && x.type !== 'video' && x.type !== 'model' && (x.required || (x.name === 'prompt' && !p.presets?.length)))
}

export interface GoInput {
  verb: string
  broken: boolean // пайплайну не хватает своих файлов: что ни добавь, задание упадёт
  needs: Kind | null // какой файл ждёт задача; null — файл не нужен
  files: number
  needStyle: boolean
  missing: string[]
  blocked: string | null // почему ставить нечего (нет пайплайна, модель не подходит)
  quoted: boolean
  quoteError: string | null
  price: string
  over: boolean // дороже лимита: нажатие — согласие
  sending: boolean
  just: boolean // поставлено только что: кнопка на миг замирает
  again: boolean // ровно это задание уже поставлено
}
export interface Go { label: string; price?: string; enabled: boolean; /** Что сделает нажатие: запуск или ещё одна попытка узнать цену. */ act?: 'quote' }

/**
 * Что написано на кнопке запуска. Она же — подсказка: пока чего-то не хватает, кнопка называет ровно один следующий шаг,
 * сверху вниз по панели, — искать, почему она серая, не приходится.
 */
export function goOf(s: GoInput): Go {
  const wait = (label: string): Go => ({ label, enabled: false })
  if (s.sending) return wait('Ставлю в очередь…')
  // Второй щелчок двойного пришёлся бы уже на «Поставить ещё раз» — и встало бы два одинаковых задания.
  if (s.just) return wait('Поставлено')
  if (s.broken) return wait('Запустить не выйдет') // раньше просьбы о файле: незачем собирать задание, которое не пойдёт
  if (s.needs && s.files === 0) return wait(s.needs === 'image' ? 'Добавь картинку' : 'Добавь видео')
  if (s.needStyle) return wait('Выбери стиль')
  if (s.missing.length) return wait(`Заполни: ${s.missing[0]}`)
  if (s.blocked) return wait('Запустить не выйдет')
  if (!s.quoted) return s.quoteError ? { label: 'Посчитать цену ещё раз', enabled: true, act: 'quote' } : wait('Считаю цену…')
  // «Ещё раз» важнее «разрешить»: задание уже стоит, и кнопка, не изменившаяся после нажатия, звала бы нажать её снова.
  return { label: s.again ? 'Поставить ещё раз' : s.over ? 'Разрешить и запустить' : s.verb, price: s.price, enabled: true }
}
