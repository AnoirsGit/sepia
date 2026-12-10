// Пресеты (шаг 13е, docs/steps/13f-presets.md): `pipelines/<id>/presets.json`. Человек даёт картинку и пару слов —
// сервер разворачивает их в скрытый промпт и зафиксированные параметры. Здесь всё про пресет: чтение и проверка файла,
// развёртка (`expand` — чистая функция), версия входа и проверка запроса. Сервер, оценка и исполнитель зовут отсюда:
// правило «что закреплено и как собирается промпт» живёт в одном месте.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { canonical, checkValue } from './quote.ts'
import type { NewRun, Pipeline, PipelineParam, PromptPreset, PromptPresetInfo } from '../../shared/types.ts'
import type { LoadedPipeline } from './pipelines.ts'

export type Values = Record<string, string | number>

/** Параметр, в который ложится развёрнутый промпт; слова человека приходят в нём же (как `MODEL_PARAM` у строк «Модель»). */
export const PROMPT_PARAM = 'prompt'
/** Место для слов человека в шаблоне промпта. */
export const USER_SLOT = '{user}'
/** Слова к пресету — «пара слов», а не второй промпт. Длиннее — отказ: остальное пресет знает сам. */
export const WORDS_MAX = 400

// Строгий объект: опечатка в ключе («lockd») — ошибка файла, а не тихо пропавший замок.
const presetSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  title: z.string().min(1),
  hint: z.string().optional(),
  prompt: z.string().min(1),
  preserve: z.string().min(1).optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  locked: z.array(z.string()).default([]),
})
const fileSchema = z.array(presetSchema)

/** Пресеты из папки пайплайна. Файла нет — пустой список; файл есть, но не тот — ошибка с причиной. */
export async function readPresets(dir: string): Promise<PromptPreset[]> {
  let text: string
  try {
    text = await readFile(join(dir, 'presets.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`presets.json не читается как JSON: ${e instanceof Error ? e.message : String(e)}`)
  }
  const parsed = fileSchema.safeParse(raw)
  if (!parsed.success) throw new Error(`presets.json не подходит под тип PromptPreset (${parsed.error.issues.map((i) => `${i.path.join('.') || 'корень'}: ${i.message}`).join('; ')})`)
  return parsed.data
}

const isFile = (x: PipelineParam) => x.type === 'image' || x.type === 'video'

/** Ошибки сверки пресетов с пайплайном; пусто — всё сходится. Как у наборов: сломанный пресет делает пайплайн проблемой. */
export function checkPresets(p: Pipeline, presets: PromptPreset[]): string[] {
  if (!presets.length) return []
  const prm = p.params.find((x) => x.name === PROMPT_PARAM)
  if (!prm || prm.type !== 'text') return [`пресеты: у пайплайна нет текстового параметра «${PROMPT_PARAM}» — развёрнутому промпту некуда встать`]
  const errors: string[] = []
  const seen = new Set<string>()
  for (const x of presets) {
    const at = `пресет «${x.id}»`
    if (seen.has(x.id)) errors.push(`${at} объявлен дважды`)
    seen.add(x.id)
    // Слова человека либо принимаются ({user} в шаблоне), либо нет (prompt закреплён). Третьего — «приняли и выбросили» — нет.
    const slot = x.prompt.includes(USER_SLOT)
    const promptLocked = x.locked.includes(PROMPT_PARAM)
    if (slot && promptLocked) errors.push(`${at}: в промпте есть ${USER_SLOT}, а ${PROMPT_PARAM} закреплён — словам человека некуда встать`)
    if (!slot && !promptLocked) errors.push(`${at}: в промпте нет ${USER_SLOT}, а ${PROMPT_PARAM} не закреплён — слова человека пропали бы молча; добавь ${USER_SLOT} или закрепи ${PROMPT_PARAM}`)
    for (const [key, value] of Object.entries(x.params)) {
      const spec = p.params.find((q) => q.name === key)
      if (key === PROMPT_PARAM) errors.push(`${at}: ${PROMPT_PARAM} задаётся шаблоном (поле prompt пресета), а не params`)
      else if (!spec) errors.push(`${at}: параметра «${key}» нет в пайплайне`)
      else if (isFile(spec)) errors.push(`${at}: файловый параметр «${key}» пресетом не задаётся — файл даёт человек`)
      else {
        // Файлы моделей и LoRA — только как строки, как у наборов: пресет пишет владелец, файл может ещё не лежать на диске.
        const err = checkValue(spec, value, `${at}, «${key}»`)
        if (err) errors.push(err)
      }
    }
    for (const name of x.locked) {
      const spec = p.params.find((q) => q.name === name)
      if (!spec) errors.push(`${at}: закреплён параметр «${name}», а его нет в пайплайне`)
      else if (isFile(spec)) errors.push(`${at}: файловый параметр «${name}» не закрепить — файл даёт человек`)
      else if (p.each?.param === name) errors.push(`${at}: «${name}» — параметр each (по нему прогон делится на шаги), его не закрепить`)
    }
  }
  return errors
}

/** Закреплённое пресетом пришло в запросе. Имена — в порядке запроса: сообщение называет ровно то, что прислали. */
export class PresetLocked extends Error {
  readonly preset: string
  readonly names: string[]
  constructor(preset: string, names: string[]) {
    super(`закреплено пресетом «${preset}»: ${names.map((n) => `«${n}»`).join(', ')} — эти значения задаёт пресет, в запросе их не передают`)
    this.preset = preset
    this.names = names
  }
}

/** Слова человека — одной фразой: лишние пробелы убраны, точка в конце, если её не было. Пусто — пусто. */
function sentence(words: string): string {
  const w = words.trim().replace(/\s+/g, ' ')
  if (!w) return ''
  return /[.!?…]$/.test(w) ? w : `${w}.`
}

/**
 * Развёртка пресета — чистая функция: из пресета и параметров запроса — параметры шага.
 *   1. Закреплённое в запросе — `PresetLocked` (сервер отвечает 422), даже если значение совпало: «не передавай» проще
 *      объяснить и проверить, чем «передавай только то же самое».
 *   2. Слова человека (`params.prompt`) встают в шаблон на место `{user}`; место без слов просто пропадает.
 *   3. Строка preserve — последней строкой: то, что модели сохранить, стоит после того, что поменять.
 *   4. Параметры: пресет поверх умолчаний, человек поверх пресета (закреплённое до сюда не доходит, см. п. 1).
 * Подстановка через split/join, а не replace: в словах человека `{user}` и `$&` — просто текст.
 */
export function expand(preset: PromptPreset, params: Values): Values {
  const locked = Object.keys(params).filter((k) => preset.locked.includes(k))
  if (locked.length) throw new PresetLocked(preset.id, locked)
  const { [PROMPT_PARAM]: words, ...rest } = params
  const filled = preset.prompt.split(USER_SLOT).join(sentence(words === undefined ? '' : String(words)))
  const body = filled.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim()
  return { ...preset.params, ...rest, [PROMPT_PARAM]: preset.preserve ? `${body}\n${preset.preserve.trim()}` : body }
}

/**
 * Версия входа: sha256 того, что решает, какой граф уйдёт в ComfyUI при тех же словах человека, — рецепт пресета
 * (промпт, preserve, значения, закреплённое), граф и привязка параметров к нодам с их умолчаниями. JSON канонический
 * (ключи по алфавиту, `canonical` из quote.ts): перестановка ключей версию не меняет, правка хоть одного значения — меняет.
 * Подпись и подсказка (пресета и параметров) не входят: от них результат не меняется. Без пресета — та же формула с
 * `null`: версия пайплайна. Файлы моделей на диске не входят: подмена весов под тем же именем версией не ловится.
 */
export function presetVersion(lp: Pick<LoadedPipeline, 'pipeline' | 'workflow'>, preset: PromptPreset | null): string {
  const recipe = preset && {
    prompt: preset.prompt,
    ...(preset.preserve !== undefined ? { preserve: preset.preserve } : {}),
    params: preset.params,
    locked: [...preset.locked].sort(), // множество: порядок в файле не важен
  }
  const bindings = lp.pipeline.params
    .map((x) => ({ name: x.name, node: x.node, input: x.input, ...(x.default !== undefined ? { default: x.default } : {}) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return createHash('sha256').update(canonical({ preset: recipe, workflow: lp.workflow, params: bindings })).digest('hex')
}

/** Пресет для API: что выбрать и чего не трогать. Промпта, preserve и значений нет — они остаются на сервере. */
export function presetInfo(lp: Pick<LoadedPipeline, 'pipeline' | 'workflow'>, preset: PromptPreset): PromptPresetInfo {
  return { id: preset.id, title: preset.title, ...(preset.hint ? { hint: preset.hint } : {}), locked: [...preset.locked], version: presetVersion(lp, preset) }
}

/** Пресет по id; нет — undefined. */
export const findPreset = (lp: LoadedPipeline, id: string | undefined): PromptPreset | undefined =>
  id === undefined ? undefined : lp.presets?.find((x) => x.id === id)

/**
 * Пресет в отпечатке согласия (шаг 5): id и версия, как пресет выглядит сейчас в этом процессе. Пресет поправили
 * после вопроса — версия другая, прежнее «да» не подходит. Пресета больше нет — версия-заглушка, которая не совпадёт.
 */
export function presetStamp(lp: LoadedPipeline, id: string | undefined): { id: string; version: string } | undefined {
  if (id === undefined) return undefined
  const preset = findPreset(lp, id)
  return { id, version: preset ? presetVersion(lp, preset) : 'нет такого пресета' }
}

export type PresetCheck =
  | { kind: 'ok'; preset: PromptPreset; supplied: Set<string> }
  | { kind: 'locked'; message: string } // 422: запрос пытается поменять то, что пресет обещает
  | { kind: 'bad'; message: string } // 400: запрос составлен неверно

/**
 * Проверка запроса с пресетом для /quote, /outputs/plan и /runs. Закреплённое проверяется первым и отдельно (422):
 * это отказ по сути контракта, а не опечатка. С пресетом граф зафиксирован целиком — правки нод и свои LoRA тоже 422.
 * `supplied` — параметры, которые даёт пресет: обязательные среди них запрос может не присылать.
 */
export function checkPresetRequest(lp: LoadedPipeline, req: NewRun): PresetCheck {
  const bad = (message: string): PresetCheck => ({ kind: 'bad', message })
  const p = lp.pipeline
  if (typeof req.preset !== 'string') return bad('preset — id пресета строкой')
  const all = lp.presets ?? []
  if (!all.length) return bad(`у «${p.title}» нет пресетов (presets.json)`)
  const preset = findPreset(lp, req.preset)
  if (!preset) return bad(`пресета «${req.preset}» у «${p.title}» нет (есть: ${all.map((x) => x.id).join(', ')})`)
  const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {}
  const names: string[] = []
  try {
    expand(preset, params)
  } catch (e) {
    if (!(e instanceof PresetLocked)) throw e
    names.push(...e.names)
  }
  const varied = req.vary && typeof req.vary === 'object' ? req.vary.param : undefined
  if (varied !== undefined && preset.locked.includes(varied) && !names.includes(varied)) names.push(varied)
  const graph: string[] = []
  if (req.nodes && typeof req.nodes === 'object' && Object.keys(req.nodes).length) graph.push('правки нод (nodes)')
  if (Array.isArray(req.loras) && req.loras.length) graph.push('свои LoRA (loras)')
  if (names.length || graph.length) {
    const why = [
      ...(names.length ? [new PresetLocked(preset.id, names).message] : []),
      ...(graph.length ? [`с пресетом «${preset.id}» не принимаются ${graph.join(' и ')}: граф пресета зафиксирован целиком`] : []),
    ]
    return { kind: 'locked', message: why.join('; ') }
  }
  if (params.preset !== undefined || varied === 'preset') {
    return bad('набор (params.preset) и пресет (preset) вместе не бывают: набор раскладывает видимые значения по полям, пресет держит свои — выбери одно')
  }
  const words = params[PROMPT_PARAM]
  if (typeof words === 'string' && words.length > WORDS_MAX) return bad(`слова к пресету (params.${PROMPT_PARAM}) — не длиннее ${WORDS_MAX} знаков, а их ${words.length}: остальное пресет знает сам`)
  return { kind: 'ok', preset, supplied: new Set([PROMPT_PARAM, ...Object.keys(preset.params)]) }
}

/**
 * Параметры шага для прогона из базы: с пресетом — развёрнутые, без него — как есть. Пресета у воркера нет — ошибка:
 * подставить «что-нибудь похожее» значило бы посчитать не то, на что соглашались.
 */
export function runParams(lp: LoadedPipeline, input: { preset?: string; params: Values }): Values {
  if (input.preset === undefined) return input.params
  const preset = findPreset(lp, input.preset)
  if (!preset) throw new Error(`пресета «${input.preset}» у «${lp.pipeline.title}» больше нет`)
  return expand(preset, input.params)
}

/**
 * Перед работой (шаг 13е, урок agent-execution/03, п. 7 — «код поменяли, пока прогон стоит»): версия пресета у воркера
 * должна совпасть с записанной при постановке. Не совпала — прогон на карту не идёт: смешать в одном прогоне две версии
 * или посчитать не то, что оценивали, хуже, чем попросить поставить заново.
 */
export function checkRunVersion(lp: LoadedPipeline, input: { preset?: string }, stored: string | null): void {
  if (input.preset === undefined) return // без пресета человек видит все параметры в прогоне; граф и так в отпечатке согласия
  const preset = findPreset(lp, input.preset)
  if (!preset) throw new Error(`пресета «${input.preset}» у «${lp.pipeline.title}» больше нет — прогон не отправлен на карту`)
  const now = presetVersion(lp, preset)
  if (now !== stored) {
    throw new Error(`пресет «${input.preset}» изменился после постановки (версия ${stored ? stored.slice(0, 12) : 'не записана'}, у воркера ${now.slice(0, 12)}) — прогон не отправлен на карту; поставь его заново, оценка посчитается по новой версии`)
  }
}
