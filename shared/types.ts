// Общие типы сервера и фронта — единственное место, где описан контракт данных.
// Только типы: файл стирается при запуске (Node 24 запускает .ts как есть), кода здесь нет.
// Слова и статусы — те же, что в уроках курса agent-execution и в db/schema.sql.

/** Состояние прогона. Переходы — docs/architecture.md, «Состояния прогона». */
export type RunStatus =
  | 'queued' // ждёт воркера
  | 'running' // воркер держит аренду и ведёт шаги
  | 'waiting_approval' // цена выше бюджета — ждёт «да» человека (этап 5)
  | 'cancelling' // нажат «Стоп», воркер ещё гасит задачу у провайдера (этап 4)
  | 'succeeded'
  | 'failed'
  | 'cancelled'

/** Состояние одного шага. `unknown` — ответ провайдера потерян и сверка не помогла (этап 2). */
export type StepStatus = 'pending' | 'submitting' | 'submitted' | 'succeeded' | 'failed' | 'cancelled' | 'unknown' | 'skipped'

/** Слова курса. У нас работает `generate` (один на файл) и позже `assemble` — собрать результаты. */
export type StepKind = 'plan' | 'quote' | 'approve' | 'generate' | 'assemble'

/**
 * Почему шаг упал — закрытый список (шаг 6). Тот же список — в ограничении базы `steps_failure_check`
 * (db/migrations/006_step_failure.sql); тест сверяет одно с другим. У шага `failed` и `unknown` причина есть всегда,
 * у остальных её нет (`steps_failure_needed`). Новая причина — правка здесь, миграция и подпись в интерфейсе.
 */
export const FAILURES = [
  'input_too_large', // ComfyUI не принял файл: больше, чем пускает его загрузка (--max-upload-size)
  'input_changed', // входной файл пропал или изменился после постановки
  'graph_rejected', // ComfyUI не принял граф: нет ноды, модели, вход не того вида
  'out_of_memory', // не хватило памяти карты
  'execution_error', // нода упала при расчёте — всё остальное, что сказал ComfyUI
  'interrupted', // задачу прервали в ComfyUI не мы
  'deadline', // срок шага вышел: считалась намного дольше оценки (шаг 5)
  'no_result', // ComfyUI сказал «готово», а файла результата нет
  'provider_error', // служебный вызов ComfyUI ответил не так, как обещает его API
  'outcome_unknown', // исход неизвестен: проверить нечем, решает человек (правило 2)
  'internal', // ошибка внутри sepia: код, диск. Непредусмотренный сбой попадает сюда — это повод его прочитать
] as const
export type Failure = (typeof FAILURES)[number]

/** Вид параметра пайплайна: от него зависит поле в форме и проверка. */
export type ParamType = 'text' | 'image' | 'video' | 'int' | 'seed' | 'select' | 'model' | 'lora'

/** Вид файла модели: диффузионная (unet), текстовый кодировщик, VAE, апскейлер (upscale_models), модель SeedVR2 (без VAE). У двух последних семейств нет. */
export type ModelKind = 'diffusion' | 'text_encoder' | 'vae' | 'upscale' | 'seedvr2'

/** Один параметр пайплайна: куда в графе ComfyUI подставить значение. */
export interface PipelineParam {
  name: string // имя в API и в форме: prompt, image, seed
  type: ParamType
  label: string // подпись поля по-русски
  node: string // заголовок ноды в графе (`_meta.title`), не её номер: номера меняются при правке графа
  input: string // имя входа этой ноды
  required?: boolean
  default?: string | number
  min?: number
  /** У `int` и `seed` — наибольшее значение; у `text` — предел длины в знаках (шаг 9б): нет его — у строк `each` 10 000, у обычного текста предела нет. */
  max?: number
  options?: string[] // для select
  /** Для `model`: какой вид файла и (необязательно) какого семейства. Список — файлы на диске (`GET /models`), не `options`. */
  kind?: ModelKind
  /** Для `model` и `lora`: семейство. У `lora` список — LoRA этого семейства с диска (`GET /loras?family=`), не `options`. */
  family?: string
  /** Параметр, который предлагается менять для сравнения: «тот же файл на четырёх моделях апскейла». */
  compare?: boolean
  /**
   * Только у `text` (шаг 10): значение — JSON-объект, записанный строкой. Сервер не примет ничего другого — ни путь к
   * файлу, ни ключ программы, — а форма показывает поле широким и моноширинным.
   */
  json?: boolean
  /**
   * Только у `text` (шаг 10): готовый пример значения — кнопка «Вставить пример» и образец для агента. В pipeline.json
   * вместо него `exampleFile` — путь к файлу от папки пайплайна; текст подставляет сервер, когда читает каталог.
   */
  example?: string
  hint?: string
}

/**
 * Задача — что человек хочет сделать с файлом (шаг 6в): закрытый список, как `FAILURES`. Его же знает схема
 * pipeline.json на сервере; подписи — `TASK_LABELS` в shared/tasks.ts. Новая задача — строка здесь и подпись там.
 * `other` — «Другое»: сюда попадает пайплайн без `task` (например, свой, импортированный), иначе его нельзя было бы выбрать.
 */
export const TASKS = ['upscale', 'upscale-video', 'restyle', 'faces', 'product-scene', 'banner', 'film', 'other'] as const
export type TaskId = (typeof TASKS)[number]

/** Строка списка «Модель» в pipeline.json: человеческое название и одна строка описания. */
export interface ModelChoice {
  id: string // ключ модели, общий для пайплайнов: krea2-pn, qwen-edit-2511, seedvr2-3b
  label: string // «Krea 2 · PN»
  hint: string // «реализм, люди и кожа»
  /** Значение параметра `model` этого пайплайна. Нет — модель зашита в граф (у «Товара в сцене» и «Баннера»). */
  value?: string
}

/**
 * «Все файлы с диска»: каждый файл вида параметра `model` (`GET /models?kind=`) становится строкой списка. Только у видов
 * без семейств (`upscale`, `seedvr2`): чужого семейства там не бывает. `notes` — строка описания для знакомых файлов.
 */
export interface DiskChoice {
  disk: true
  notes?: Record<string, string>
}

/** Куда ведёт выбор «задача × модель»: обычный прогон. `params` — значение параметра модели; пусто — модель в графе. */
export interface TaskTarget {
  pipelineId: string
  params: Record<string, string>
}

/** Галочка у модели («Доводить лица»): с ней прогон идёт через другой пайплайн той же модели. */
export interface TaskToggle {
  id: string
  label: string
  hint?: string
  target: TaskTarget
}

/** Строка «Модель» в каталоге задач. */
export interface TaskModel {
  id: string // ключ из pipeline.json; у файла с диска — имя файла (4x-UltraSharp.pth)
  label: string
  hint: string
  source: 'manifest' | 'disk' // объявлена в pipeline.json или найдена на диске
  media: 'image' | 'video' | null // какие файлы ждёт пайплайн; null — файлов не ждёт
  target: TaskTarget
  toggles: TaskToggle[]
}

/** Задача каталога (`GET /tasks`): что видят форма и агент. Первая модель — по умолчанию. */
export interface Task {
  id: TaskId
  label: string
  models: TaskModel[]
}

/** Пайплайн — граф ComfyUI в API-формате плюс описание того, что в нём можно менять. */
export interface Pipeline {
  id: string // имя папки в pipelines/
  title: string
  description: string
  /** Что получается: картинки, ролики, звук (шаг 9б — только у пайплайна-команды) или «файл» (`tool`). */
  kind: 'image' | 'video' | 'audio' | 'tool'
  /** Задача, в которой пайплайн виден в форме (шаг 6в). Нет — попадает в «Другое» (`other`) одной строкой. */
  task?: TaskId
  /** Строки списка «Модель», которые даёт этот пайплайн в своей задаче. */
  choices?: Array<ModelChoice | DiskChoice>
  /**
   * Галочка: этот пайплайн — та же модель, что базовый пайплайн задачи, и что-то сверху. `krea2-face` — это
   * `krea2-i2i` и FaceDetailer, галочка «Доводить лица». Форма выбирает его, когда галочка стоит.
   */
  toggle?: { id: string; label: string; hint?: string }
  /**
   * Воркфлоу одного замысла в нескольких вариантах («простой», «с лицами», «только лица»): пайплайны с одним
   * `group.id` — варианты друг друга. Интерфейс показывает группу одним пунктом и переключает вариант на месте.
   * `order` — порядок среди вариантов (меньше — раньше; первый — тот, что стоит в списках). Без `group` пайплайн сам по себе.
   */
  group?: { id: string; label?: string; order?: number }
  /** Короткая подпись варианта внутри группы: «простой», «с лицами», «только лица». */
  variant?: string
  params: PipelineParam[]
  /**
   * По значениям какого параметра прогон делится на шаги: по одному шагу на значение.
   * `image` — «в архиве двадцать картинок — двадцать шагов»; `seed` — «три сида — три генерации»;
   * `text` (шаг 9б, только у пайплайна-команды) — «три строки — три шага», значения — сами строки.
   */
  each?: { param: string; max: number }
  /**
   * Готовые наборы значений параметров: «стиль = инструкция + LoRA + сила». Выбирается в форме как обычный
   * параметр `preset`; при сравнении (`vary.param === 'preset'`) каждый шаг берёт свой набор. Значения набора
   * перекрывают `params` запроса.
   */
  presets?: Preset[]
  /**
   * Свои LoRA: из какой папки `models/loras/<family>/` их можно брать и после какой ноды (по заголовку)
   * встраивать цепочку загрузчиков. Нет поля — пайплайн LoRA не принимает.
   */
  lora?: { family: string; after: string }
  /** В какую ноду провайдер подставляет префикс имени результата, чтобы потом найти файл шага. */
  output: { node: string; input: string }
  /**
   * Исполнитель (шаг 9а). Нет поля — граф ComfyUI, как раньше. `command` — шаг запускает программу на этом ПК:
   * графа нет, параметры (`node: "job"`, `input` — имя поля) уходят в аргументы и в `job.json` папки шага.
   */
  runner?: CommandRunner
  vramGb: number // сколько памяти карты нужно — по замеру владельца
  estSeconds: number // оценка одной генерации, пока нет своей истории
  /**
   * Секунды карты на знак строки (шаг 9г), пока нет своей истории: у пайплайна со строками (`each` по `text`) оценка
   * шага — знаки строки × это число, а не `estSeconds`. Только у строк: у картинки знаков нет.
   */
  estPerChar?: number
  models: string[] // файлы моделей, без которых граф не запустится
  /** Проверка «ноды и модели на месте»; null — ещё не проверяли (ComfyUI был выключен). */
  check?: { ok: boolean; missing: string[]; at: string } | null
}

/**
 * Исполнитель «команда» (шаг 9а): какую программу запускает шаг. Программа и аргументы — здесь, в описании пайплайна,
 * а не в запросе: запрос даёт только значения параметров. Оболочки нет: `argv` уходит в exec массивом, значение
 * параметра — всегда один аргумент, сколько бы в нём ни было пробелов и `;`.
 *
 * Подстановки в элементах `argv`: `{param:имя}` — значение параметра (файл-вход — путь к нему), `{out}` — папка
 * результата, `{job}` — путь к `job.json`, `{work}` — папка шага. `ext` — расширение файла результата в `{out}`.
 * `{dir}` (шаг 9г) — абсолютный путь папки самого пайплайна; раскрывается при загрузке каталога, можно и в `argv[0]`
 * (`"{dir}/../bin/программа"`), в других полях описания — ошибка. Каталог отдаёт `argv` уже раскрытым.
 */
export interface CommandRunner {
  kind: 'command'
  argv: string[]
  ext: string
  /**
   * `false` — программе видеокарта не нужна (шаг 10): шаг не берёт общий замок карты, не ждёт её отдыха и не пишет его
   * после себя, а кредитов не стоит — кредит это секунда карты. Нет поля — нужна, как у всех прежних команд.
   */
  card?: boolean
}

/** Профиль команд (шаг 9д): что владелец разрешил просить по HTTP. Описание полей — docs/contract.md. */
export interface CommandProfile {
  id: string
  label: string
  programs: string[] // файл или папка (со «/» на конце)
  cwd: string[]
  env: string[] // имя или начало имени со «*»
  maxSeconds: number
  maxVramGb: number
  maxCredits: number
}

/** Команда клиента, проверенная и с подставленными умолчаниями: так она лежит в прогоне. */
export interface CommandSpec {
  profile: string
  argv: string[] // без оболочки и без подстановок: каждый элемент — ровно один аргумент
  cwd: string
  env: Record<string, string>
  label: string
  timeoutSeconds: number
  estSeconds: number
  vramGb: number
}

/** Тело `POST /commands`. */
export type NewCommand = Pick<CommandSpec, 'profile' | 'argv' | 'cwd'> & Partial<CommandSpec> & { budgetCredits?: number }

/** Ответ `GET /commands`: можно ли сейчас ставить команды. */
export interface CommandsInfo {
  ready: boolean
  reason: string | null
  worker: boolean
  gate: 'alive' | 'absent'
  holdUntil: string | null
  lock: string | null
  duty: { duty: number; tempMax: number } | null // регулятор карты; null — выключен
  profiles: CommandProfile[]
}

/** Кусок вывода программы: `GET /runs/:id/steps/:seq/log`. */
export interface LogChunk { attempt: number; from: number; next: number; size: number; done: boolean; text: string }

/** Оценка до запуска. 1 кредит = 1 секунда работы видеокарты. */
export interface Quote {
  credits: number
  seconds: number
  /**
   * Сколько это займёт на часах, если карта свободна: секунды карты вместе с её отдыхом (регулятор, шаг 9д). На цену не
   * влияет. У команды без карты (шаг 10) `credits` и `seconds` — 0, а здесь — сколько будет идти программа.
   */
  wallSeconds: number
  steps: number
  basis: 'manifest' | 'history' // из описания пайплайна или из своих прошлых прогонов
  samples: number // сколько прошлых прогонов в оценке
  /** Хэш того, что будет запущено: пайплайн, параметры, файлы; с шага 5 — ещё граф и потолок цены. К нему привязано согласие. */
  paramsHash: string
  /** Лимит, с которым сервер сравнит оценку: `budgetCredits` из запроса, иначе общий лимит сервера. Оценка выше — прогон встанет ждать согласия. */
  budget: number
}

export interface Run {
  id: string
  pipelineId: string
  status: RunStatus
  params: Record<string, string | number>
  items: Array<string | number> // значения параметра `each`: имена файлов, сиды или (шаг 9б) сами строки текста
  vary: Vary | null // сравнение вариантов, если прогон его просил
  loras: LoraUse[]
  nodes: NodeEdits // правки литералов графа; у прогонов без них — {}
  /** Имя на диске → как файл назывался у человека. Чтобы показывать «cafe.png», а не uuid. */
  itemNames: Record<string, string>
  save: SaveOptions | null
  /** Только у команды клиента (шаг 9д): что запускаем. Значений переменных здесь нет, только имена. */
  command?: Omit<CommandSpec, 'env' | 'estSeconds'> & { env: string[] }
  steps: number // сколько шагов в прогоне
  doneSteps: number // сколько из них закончено — чтобы список очереди не запрашивал каждый прогон отдельно
  budgetCredits: number
  spentCredits: number
  pauseSeconds: number // сколько прогон ждал отдыха карты (регулятор, шаг 9д); в `spentCredits` не входит
  attempt: number // сколько раз прогон брали в работу: ограждающий номер аренды, растёт и при «ComfyUI не отвечает»; человеку не показывается
  reclaims: number // сколько раз прогон подобрали после падения воркера (события `run.reclaimed`): «попытка» в интерфейсе = это + 1
  cancelRequested: boolean
  error: string | null
  position: number | null // место в очереди, пока queued
  reason: string | null // одной фразой, почему queued-прогон ждёт; у остальных null
  createdAt: string
  updatedAt: string
}

export interface Step {
  runId: string
  seq: number
  kind: StepKind
  status: StepStatus
  idempotencyKey: string // `<run_id>:<seq>` — один и тот же при любом повторе
  providerJobId: string | null
  item: string | number | null // какой файл или сид обрабатывает шаг; считается из `seq`, колонки в базе нет
  variant: string | number | null // значение параметра сравнения у этого шага; null — сравнения нет
  /** `gpuSeconds` — сколько карта считала шаг; остальное (`Media`) — что получилось. `seconds` там — длина ролика или звука. */
  /** `path` — где файл лежит, от корня `root` (нет поля — корень `outputs`). */
  /** `wallSeconds` — только у команды без карты (`runner.card: false`, шаг 10): сколько она шла на часах; `gpuSeconds` у неё 0. */
  result: ({ url: string; path: string; root?: string; gpuSeconds: number; wallSeconds?: number } & Media) | null
  /** Почему шаг упал; у `skipped` — почему пропущен («имя занято, save.onTaken = skip»). */
  error: string | null
  /** Вид сбоя из закрытого списка: есть у `failed` и `unknown`, у остальных null (шаг 6). */
  failure: Failure | null
  updatedAt: string
  starred: boolean // отмечен владельцем как лучший; хранится на сервере, чтобы телефон и компьютер видели одно
  exit?: StepExit | null // чем кончилась программа; только у команды клиента (шаг 9д), null — итога ещё нет
}

/** Итог последней попытки программы (шаг 9д): код выхода или сигнал и стенные секунды от её запуска. */
export interface StepExit { code: number | null; signal: string | null; seconds: number; attempt: number }

/**
 * Журнал (шаг 6) — числа урока `agent-execution/06-failed-runs` по своим прогонам за период. Секунды — секунды карты
 * по отметкам ComfyUI, то же, что кредиты. Прогон попадает в период по времени постановки.
 */
export interface Journal {
  days: number // 0 — за всё время
  runs: { total: number; succeeded: number; failed: number; cancelled: number; open: number } // open — ещё идут или ждут согласия
  /** Доля выполненных: выполнено / (все − остановленные человеком − ещё идущие). Ждущие согласия — в знаменателе. null — делить не на что. */
  doneShare: number | null
  counted: number // знаменатель доли: сколько прогонов в ней считалось
  gpuSeconds: number // списано за период по всем прогонам, включая упавшие и остановленные
  costPerDone: number | null // все траты / число выполненных: брак — часть цены того, что дошло
  /** Секунды от постановки до «готово» у выполненных, ближайшим рангом: p50 — середина, p95 — медленный хвост. */
  timeToDone: { p50: number; p95: number; n: number } | null
  asked: number // прогонов, где система спросила человека: согласие на цену или «исход неизвестен»
  resubmitted: number // шагов, отправленных в ComfyUI больше одного раза (после падений и пропаж)
  failures: FailureRow[] // упавшие шаги по видам, частые сверху
  /** Что случалось, но провалом не стало: ComfyUI не отвечал, воркер умирал, человек остановил, бюджет — спросили. */
  incidents: { comfyDown: number; reclaimed: number; stopped: number; overBudget: number }
  pipelines: Array<{ pipelineId: string; runs: number; gpuSeconds: number }> // секунды карты по пайплайнам, дорогие сверху
}

export interface FailureRow {
  failure: Failure
  steps: number
  runs: number
  gpuSeconds: number // сколько карта отработала на эти шаги до сбоя (до шага 6 не записывалось — там 0)
  last: { runId: string; seq: number; error: string | null; at: string } // последний случай: открыть и прочитать
}

/** Событие прогона. `id` растёт: по нему поток продолжается после обрыва (Last-Event-ID). */
export interface RunEvent {
  id: number
  runId: string
  type:
    | 'run.queued' // payload.steps; с телеметрией ещё payload.traceparent — контекст спана создания по W3C (шаг 8)
    | 'run.claimed'
    | 'run.waiting_comfy' // ComfyUI не готов (нет связи, запускается) или пауза «Играю до …»: прогон в очереди, не провален (payload.reason, payload.since — с какого часа)
    | 'run.comfy_back' // ComfyUI снова отвечает: прежняя причина ожидания снята
    | 'run.waiting_memory' // прогону-команде не хватает памяти карты или она неизвестна (шаг 9в): прогон в очереди, не провален; payload.reason — «жду память карты: нужно N ГБ, свободно M из T ГБ», payload.since. В телеметрии — событие sepia.run.waiting_memory, исход waiting_memory
    | 'run.memory_back' // памяти карты снова хватает: прежняя причина ожидания снята
    | 'run.reclaimed' // прогон подобрал другой воркер после смерти прежнего
    | 'run.planned' // имена файлов результата посчитаны и записаны в журнал (шаг 0): при продолжении берутся оттуда
    | 'step.submitted'
    | 'step.waiting_lock' // команда ждёт общий замок карты (шаг 9д): время не списывается; payload.reason
    | 'step.cooling' // карта отдыхает или остывает (регулятор, шаг 9д): шаг ждёт, время не списывается; payload.reason
    | 'step.cooled' // отдых кончился; payload.pauseSeconds — сколько ждали
    | 'step.started' // программа команды пошла: отсюда считаются её секунды и срок
    | 'step.progress' // в базу не пишется: идёт в поток напрямую, после обрыва не догоняется
    | 'step.succeeded'
    | 'step.failed'
    | 'step.skipped' // имя занято, а в запросе save.onTaken = skip: шаг не считался
    | 'step.unknown'
    | 'step.reconciled' // сверка нашла задачу у провайдера
    | 'step.cancelled' // задача шага остановлена по «Стоп»; payload.gpuSeconds — сколько карта успела отработать (списано)
    | 'run.waiting_approval'
    | 'run.approved'
    | 'approval.granted' // согласие дано: одноразовое, со сроком (шаг 5)
    | 'approval.used'
    | 'run.cancel_requested'
    | 'run.cancelled'
    | 'run.succeeded'
    | 'run.failed'
  payload: Record<string, unknown>
  createdAt: string
}

export interface RunDetail {
  run: Run
  steps: Step[]
  events: RunEvent[]
}

/** Что с картой и с ComfyUI прямо сейчас. */
export interface GpuStatus {
  comfy: 'up' | 'down'
  device: string | null
  vramTotalMb: number | null
  vramFreeMb: number | null
  queueRunning: number // сколько задач ComfyUI выполняет
  queuePending: number // сколько ждёт в его собственной очереди (в т.ч. чужих, не наших)
}

/**
 * Состояние исполнителя (шаг 3): семь слов. `external` — ComfyUI запущен не нами: используем, не гасим и не выгружаем.
 * `offline` — gate молчит (пульс старый): ПК не в сети или служба стоит.
 */
export type ExecutorState = 'ready' | 'starting' | 'sleeping' | 'held' | 'external' | 'failed' | 'offline'

export interface Executor {
  name: string
  state: ExecutorState
  reason: string // одной фразой, по-русски: «подниму, когда будет работа», «пауза до 03:00 · …»
  since: string | null // с какого времени держится это состояние
  comfyOwned: boolean // ComfyUI запущен нашей службой sepia-comfy
  vramUsedMb: number | null
  vramTotalMb: number | null
  desired: 'up' | 'auto' | 'hold'
  holdUntil: string | null // «Играю до …»; только пока desired = hold
  heartbeatAt: string | null
}

/** Откуда задача в очереди ComfyUI: наш шаг (prompt_id посчитан из ключа шага) или чужая. */
export type ComfySource = 'sepia' | 'чужая'

export interface ComfyJob {
  id: string
  status: 'running' | 'pending'
  source: ComfySource
  createdAt: string | null
  runId?: string // только у наших
  seq?: number
  /** Только у наших и только у идущей: ComfyUI шлёт проценты лишь тому, кто поставил задачу. */
  progress?: { value: number; max: number; percent: number }
}

/** Снимок очереди ComfyUI, который сделал gate (сервер к ComfyUI не ходит). */
export interface ComfyQueue {
  state: ExecutorState
  at: string | null // когда gate сделал снимок; null — снимка нет
  running: ComfyJob[]
  pending: ComfyJob[]
}

export interface NewRun {
  pipelineId: string
  params: Record<string, string | number> // общие для всех шагов
  /**
   * Значения параметра `each`: имена загруженных файлов, сиды или (у `each` по параметру `text`, шаг 9б) сами строки —
   * непустые и не длиннее `max` параметра. Сколько значений — столько шагов.
   */
  items?: Array<string | number>
  /**
   * Сравнение вариантов: каждый файл прогоняется с каждым значением этого параметра.
   * Шагов становится `items × values`; шаг `seq` — это `items[i]` и `values[v]`, где `seq = i × values.length + v + 1`.
   */
  vary?: Vary
  save?: SaveOptions
  /** Свои LoRA по порядку; сила от -2 до 2. Встраиваются после ноды `pipeline.lora.after`. */
  loras?: LoraUse[]
  /** Правки литералов графа: только существующие литеральные входы существующих нод (проверяется по графу и типам ComfyUI). */
  nodes?: NodeEdits
  budgetCredits?: number
}

/** Значение входа ноды, которое можно поменять: число, строка или переключатель. */
export type NodeValue = string | number | boolean
/** Правки литералов графа: номер ноды → вход → значение. */
export type NodeEdits = Record<string, Record<string, NodeValue>>

/** Смысловые группы входов графа (то, что влияет на результат); `other` — остальное, по кнопке «показать всё остальное». */
export type NodeGroupId = 'models' | 'lora' | 'sampler' | 'size' | 'prompts' | 'video' | 'other'

/** Один литеральный вход ноды графа. */
export interface NodeInput {
  nodeId: string
  title: string // заголовок ноды (`_meta.title`)
  classType: string
  input: string
  value: NodeValue // значение, записанное в графе
  type: 'select' | 'int' | 'float' | 'text' | 'bool'
  typed: boolean // тип и варианты взяты у ComfyUI (`/object_info`) или из его кэша; иначе угаданы по значению
  options?: string[]
  min?: number
  max?: number
  step?: number
  kind?: ModelKind // для входов-файлов моделей: список — `GET /models`, с семейством
  /** Вход уже задаёт параметр пайплайна с таким именем: менять там, а не здесь. */
  curatedBy?: string
}
export interface NodeGroup { id: NodeGroupId; label: string; inputs: NodeInput[] }
/** Ответ `GET /pipelines/:id/nodes`. */
export interface PipelineNodes { groups: NodeGroup[]; typed: boolean }

export interface LoraUse {
  name: string // путь от models/loras: `qwen/anime.safetensors`
  strength: number
}

/** LoRA, которая лежит у ComfyUI. */
export interface LoraFile {
  name: string // путь от models/loras
  family: string // ручной выбор, иначе из заголовка файла, иначе первая папка пути (в корне — '')
  familySource: 'manual' | 'file' | 'folder' | 'name' // откуда семейство: выбрано вручную / записано в файле / по папке / по имени файла (последняя догадка)
  bytes: number
  triggers: string[] // слова-триггеры из описания файла, если они там есть
  title: string | null // человеческое название из описания, если есть
}

/** Семейство моделей, которое объявил хотя бы один пайплайн (`lora.family`): выбор для LoRA. */
export interface FamilyInfo {
  id: string // qwen, krea2
  label: string // «Qwen», «Krea 2»
}

/** Файл модели у ComfyUI. */
export interface ModelFile {
  name: string // путь от папки вида — ровно то, что ждёт нода-загрузчик: `krea2/krea2_pn_fp8.safetensors`
  kind: ModelKind
  family: string | null // ручной выбор, иначе первая папка пути, иначе неизвестно
  familySource: 'manual' | 'folder' | 'name' | null // 'name' — догадка по имени файла: в корне папки (qwen-…gguf, krea2_….safetensors)
  bytes: number
}

/** Куда и под каким именем класть результаты. Всё необязательно: без этого файлы лягут в корень результатов. */
export interface SaveOptions {
  /** Корень из `GET /fs/roots`; по умолчанию `outputs`. Писать можно только в корни с режимом `rw`. */
  root?: string
  /** Папка внутри корня: `клиент/баннеры`. Выйти за корень нельзя. */
  dir?: string
  /**
   * Шаблон имени без расширения. Подстановки: `{name}` — имя исходного файла, `{variant}` — значение параметра
   * сравнения (модель), `{pipeline}`, `{seq}` — номер шага, `{date}` — 2026-11-30, `{time}` — 14-05, `{run}` —
   * короткий номер прогона. По умолчанию `{name}__{variant}`, без сравнения — `{name}__{pipeline}`.
   */
  pattern?: string
  /** Имя занято на диске: `suffix` (по умолчанию) — добавить -2, -3; `skip` — не считать, шаг станет `skipped`. */
  onTaken?: 'suffix' | 'skip'
}

/** Корень, как его видит интерфейс: без пути на диске (docs/contract.md, «Папки и файлы»). */
export interface FsRoot {
  id: string
  label: string
  mode: 'ro' | 'rw'
}

/** Запись в списке папки: папка или медиафайл (скрытое и прочие типы не показываются). */
export interface FsEntry {
  name: string
  kind: 'dir' | 'image' | 'video'
  size: number // у папки 0
  mtime: string // ISO
  media?: number // у папки: сколько медиафайлов лежит прямо в ней
}

export interface FsListing {
  root: string
  path: string // от корня; '' — сам корень
  mode: 'ro' | 'rw'
  entries: FsEntry[] // папки сверху, потом файлы
  truncated: boolean // показаны не все: больше FS_LIST_LIMIT
  freeBytes: number | null // свободно на диске этого корня; null — узнать не вышло
}

/** Файл, который ComfyUI сделал сам (корень `comfy`, только чтение). */
export interface ComfyResult {
  fsItem: string // `fs:comfy/<путь>` — готовый вход для пайплайна
  name: string
  folder: string // папка внутри корня; '' — прямо в корне
  mtime: string // ISO
  size: number
  kind: 'image' | 'video'
  width?: number // если узнали по заголовку файла дёшево
  height?: number
  thumb: string // адрес превью (/fs/thumb)
  file: string // адрес самого файла (/fs/file)
}

/** Пачка: файлы одной папки, записанные с разрывом не больше 30 секунд, — один пакетный запуск ComfyUI. */
export interface ComfyBatch {
  id: string
  folder: string
  at: string // ISO: время самого свежего файла
  items: ComfyResult[] // от новых к старым
}

export interface ComfyResultsPage {
  available: boolean // false: корня `comfy` нет (или папка ещё не создана)
  batches: ComfyBatch[]
  next: string | null // значение `before` для следующей страницы; null — конец
}

/** Что видно в графе, зашитом в файл. Всё остальное (extra_data, ключи, токены) нарочно отбрасывается. */
export interface ComfyMeta {
  hasGraph: boolean
  model?: string
  loras?: Array<{ name: string; strength?: number }>
  seed?: number
  steps?: number
}

/** Избранная папка (таблица `places`). */
export interface Place {
  id: string
  root: string
  path: string
  label: string
  createdAt: string
}

/** Откуда начинать выбор папки: корни, избранное и папки из прошлых прогонов. */
export interface Places {
  roots: FsRoot[]
  favourites: Place[]
  recent: Array<{ root: string; path: string; usedAt: string }>
}

/** Лимиты `fs:`-входов: сколько файлов даёт одна папка (как архив) и какие префиксы у входа с этого ПК. */
export const FS_ITEM_PREFIX = 'fs:'
export const FS_FOLDER_MAX = 500

/** Какие файлы получатся — до запуска. Имя занято — к нему добавится `-2`, `-3`: готовое не затирается. */
export interface OutputPlan {
  root: string // корень результатов для показа (`~/Pictures/sepia`); не путь для доступа
  rootId?: string // id корня из roots.json (нет поля — `outputs`)
  /** `skip` — имя занято, а save.onTaken = skip: этот шаг не будет считаться. */
  files: Array<{ item: string | number; variant: string | number | null; path: string; skip?: boolean }> // путь от корня
  warnings: string[] // по-русски: «имя занято, будет cat__x2-2.png»
}

export interface Preset {
  id: string // ключ: попадает в {variant} имени файла
  label: string // подпись в форме и в сравнении
  hint?: string
  values: Record<string, string | number>
}

export interface Vary {
  param: string
  values: Array<string | number>
}

/**
 * Что лежит в файле: нужно экрану сравнения, чтобы показать «было 768×768 — стало 3072×3072». Звук и текст (шаг 9б)
 * бывают только результатом пайплайна-команды; загрузки и входы `fs:` — по-прежнему картинки и видео.
 */
export interface Media {
  kind: 'image' | 'video' | 'audio' | 'text'
  width: number | null // null — не смогли прочитать; у звука и текста null
  height: number | null
  seconds: number | null // длина видео или звука (ffprobe); у картинки и текста null, null и когда ffprobe не смог
  fps?: number | null // частота кадров видео, если удалось прочитать: нужна шагу «кадр вперёд»
  bytes: number | null
  /** Только у текста (шаг 9б): начало файла, до 500 знаков, с «…», если обрезано. Ленте хватает; файл целиком — по `url`. */
  text?: string
}

/** Загруженный файл. Архив с картинками сервер распаковывает и отдаёт по записи на каждую. */
export interface Upload extends Media {
  kind: 'image' | 'video' // на вход — только картинки и видео: звук и текст бывают лишь результатом (шаг 9б)
  name: string // имя, под которым файл лежит у нас; его и передают в `items` или в параметр-файл
  original: string // как файл назывался у человека
  bytes: number
  url: string // откуда фронт берёт превью
  /** Картинка-превью, если `url` сам не картинка (у входа `fs:` с ПК — кадр из /fs/thumb). */
  thumb?: string
}

/** Ошибка API: одно тело на все отказы. */
export interface ApiError {
  error: string // короткий код: not_found, bad_params, not_implemented
  message: string // по-русски, для человека
  stage?: number | string // для not_implemented: на каком шаге docs/roadmap.md это появится (бывает «1б», «4б»)
}

/**
 * Весь API одной строкой на метод. Фронт ходит только через этот интерфейс:
 * сегодня за ним подделка (web/src/shared/api/mock.ts), по мере этапов — настоящий сервер.
 */
export interface Api {
  health(): Promise<{ ok: true; version: string; db: 'up' | 'down' }>
  gpu(): Promise<GpuStatus>
  /** Состояние исполнителя: запущена ли карта и почему (читается из базы, пишет sepia-gate). */
  executor(): Promise<Executor>
  /** «Запустить» (up) — разово поднять ComfyUI; auto — вернуть автоматику и снять паузу. */
  setDesired(desired: 'up' | 'auto'): Promise<Executor>
  /** «Играю до …»: ISO-время конца паузы; null — снять паузу. */
  setHold(until: string | null): Promise<Executor>
  /** Очередь ComfyUI: идущая и ждущие задачи, наши и чужие. */
  comfyQueue(): Promise<ComfyQueue>
  listPipelines(): Promise<Pipeline[]>
  getPipeline(id: string): Promise<Pipeline>
  /** Каталог «задача × модель» (шаг 6в): задачи, их модели и галочки, у каждой — пайплайн и параметр, куда она ведёт. */
  listTasks(): Promise<Task[]>
  /** Картинка, видео или zip с картинками. */
  upload(file: Blob, name: string): Promise<Upload[]>
  /** Папки, которые уже есть в корне результатов, — подсказки для поля «папка». */
  listOutputDirs(): Promise<{ root: string; dirs: string[] }>
  /** Корни, о которых знает sepia (файл ~/.config/sepia/roots.json на этом ПК). */
  fsRoots(): Promise<FsRoot[]>
  /** Папки и медиафайлы одной папки; `sort: 'new'` — файлы от новых к старым. */
  fsList(root: string, path: string, sort?: 'name' | 'new'): Promise<FsListing>
  /** Создать папку (только в корне `rw`). */
  fsMkdir(root: string, path: string): Promise<void>
  /** Адрес маленького превью файла (JPEG). Не запрос: ничего не ждёт. `size` — длинная сторона, без него 160. */
  fsThumbUrl(root: string, path: string, size?: 96 | 160 | 320): string
  /** Результаты ComfyUI из корня `comfy`, пачками, от новых к старым. `before` — курсор из прошлой страницы. */
  comfyResults(limit?: number, before?: string): Promise<ComfyResultsPage>
  /** Модель, LoRA, сид и шаги из графа в файле ComfyUI (`fs:comfy/…`). */
  comfyMeta(item: string): Promise<ComfyMeta>
  /** Корни, избранное, недавние папки. */
  listPlaces(): Promise<Places>
  addPlace(root: string, path: string, label?: string): Promise<Place>
  deletePlace(id: string): Promise<void>
  /** Какие файлы получатся из этого запроса. Ничего не создаёт. */
  planOutputs(req: NewRun): Promise<OutputPlan>
  /** Все готовые результаты одного исходного файла — из любых прогонов и пайплайнов. Для сравнения «по файлу». */
  resultsFor(item: string): Promise<Array<{ run: Run; step: Step }>>
  /** Лента главного экрана: последние прогоны вместе с шагами (свежие сверху), идущие и в очереди — тоже. */
  recentRuns(limit?: number): Promise<RunDetail[]>
  /** LoRA у ComfyUI; `family` — только это семейство (с учётом ручного выбора); без него — все. */
  listLoras(family?: string): Promise<LoraFile[]>
  /** Семейства из загруженных пайплайнов, с подписями. */
  loraFamilies(): Promise<FamilyInfo[]>
  /** Выбрать семейство LoRA вручную; `null` снимает выбор (дальше — запись в файле, потом папка). Отдаёт обновлённую LoRA. */
  setLoraFamily(name: string, family: string | null): Promise<LoraFile>
  /** Входы графа пайплайна, которые влияют на результат, по группам; `all` — ещё и остальные. */
  getNodes(pipelineId: string, all?: boolean): Promise<PipelineNodes>
  /** Файлы моделей у ComfyUI (только чтение); `family` — только это семейство. */
  listModels(kind?: ModelKind, family?: string): Promise<ModelFile[]>
  /** Выбрать семейство файла модели вручную; `null` снимает выбор. Отдаёт обновлённый файл. */
  setModelFamily(kind: ModelKind, name: string, family: string | null): Promise<ModelFile>
  /** Добавить свою LoRA файлом (.safetensors) в папку семейства. */
  uploadLora(file: Blob, name: string, family: string): Promise<LoraFile>
  /** Скачать LoRA по ссылке (Hugging Face или Civitai) в папку семейства. Долгое: ответ сразу, файл появится позже. */
  fetchLora(url: string, family: string): Promise<{ accepted: true; name: string }>
  /** Отметить шаг как лучший или снять отметку. */
  starStep(runId: string, seq: number, starred: boolean): Promise<void>
  /** Убрать прогон из ленты (файлы на диске не трогаются). */
  hideRun(runId: string): Promise<void>
  /** Ссылка на zip с результатами прогона; `starred` — только отмеченные. */
  zipUrl(runId: string, starred?: boolean): string
  quote(req: NewRun): Promise<Quote>
  createRun(req: NewRun): Promise<Run>
  listRuns(): Promise<Run[]>
  getRun(id: string): Promise<RunDetail>
  cancelRun(id: string): Promise<Run>
  approveRun(id: string, paramsHash: string): Promise<Run>
  /** Журнал (шаг 6): что было с прогонами за последние `days` суток; 0 — за всё время. */
  journal(days: number): Promise<Journal>
  /**
   * Поток событий; возвращает функцию «отписаться». `afterId` — с какого события продолжать.
   * `onState` сообщает, есть ли связь: по нему интерфейс рисует «связь потеряна, переподключаюсь».
   */
  subscribe(
    runId: string,
    afterId: number,
    onEvent: (e: RunEvent) => void,
    onState?: (state: 'open' | 'reconnecting') => void,
  ): () => void
}
