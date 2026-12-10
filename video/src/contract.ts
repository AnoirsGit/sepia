// Контракт видео-линии «урок → ролик и рилс»: данные, которые передают друг другу разбор блока, озвучка и рендер.
// Только типы: кода здесь нет, файл стирается при запуске (Node запускает .ts как есть).
// Линия живёт рядом с очередью sepia и её ядро не использует, поэтому типы лежат здесь, а не в shared/types.ts.
// Что входит, раскладка папок и команды — docs/video-pipeline.md.
//
// Путь данных:
//   урок.md ─ parseVideoBlock ─► LessonManifest ─ voiceLesson ─► VoiceTrack ─ planFilm ─► FilmProps ─ renderFilm ─► .mp4
// Каждая стрелка — чистая передача данных через JSON-файл в data/video/<id урока>/, поэтому любой шаг можно
// повторить отдельно и посмотреть глазами, что он получил на вход.

// ───────────────────────────── 1. Манифест урока: что написано в блоке «Для видео» ─────────────────────────────

/** Код или вывод под сценой — то, что зритель видит в кадре буква в букву. */
export interface CodeBlock {
  lang: string | null // слово после ``` («python», «bash»); null — языка нет: обычно это вывод терминала
  text: string // строки между ``` как есть, без завершающего перевода строки
}

/** Одна сцена блока. Тексты копируются как есть: разбор ничего не пересказывает и не чистит. */
export interface Scene {
  number: number // с единицы, подряд — как в блоке
  lineId: string // id реплики со всем текстом сцены: `scene-01` (номер в две цифры)
  title: string // «Зацепка: сумма, которая не сходится»
  reelTitle: string // название рилса из строки сцены, без «ёлочек»
  claimedSeconds: number // «25 сек» из строки сцены: оценка автора по словам, а не длина звука
  narration: string // текст диктора слово в слово; обратные кавычки вокруг кода остаются, как в блоке
  illustration: string // описание иллюстрации словами; кадр из него — раздел 4а ниже (Art)
  code: CodeBlock[] // блоки ``` под таблицей сцены, по порядку
  notes: string[] // прочие строки под сценой («(сокращено)»): храним, чтобы разбор ничего не терял; в кадр не идут
}

/** Кусок рилса: сцена целиком или обрезанная «до слов …». */
export interface ReelPart {
  scene: number // номер сцены
  until: string | null // фраза из «(до слов «…»)»: рилс обрывает сцену перед ней; null — сцена целиком
  /**
   * Какая реплика звучит в этом куске. Сцена целиком — `lineId` самой сцены. Обрезанная — своя реплика
   * `scene-01-reel-1` (сцена 1 в рилсе 1): меток слов у нас нет, резать готовый звук нечем, поэтому
   * обрезанный текст озвучивается отдельным файлом.
   */
  lineId: string
  narration: string // что звучит: текст сцены целиком или его часть до фразы `until` (без пробелов в конце)
}

/** Строка таблицы «Нарезка на рилсы». */
export interface Reel {
  number: number // столбец «Рилс»
  parts: ReelPart[] // столбец «Сцены»: «1 (до слов «И сразу вопрос») + 2» — два куска
  titles: string[] // «Как назвать (варианты)», без «ёлочек»
  caption: string // «Подпись на экране», как в блоке
}

/** Шапка блока: четыре жирные строки до первой сцены. */
export interface VideoHeader {
  about: string // строка «Ролик:» как есть: «около 1 минуты · 3 сцены. …»
  audience: string // «Для кого:»
  titles: string[] // «Название (варианты):», без «ёлочек»
  description: string // «Описание одной строкой:»
}

/** Всё, что разбор достал из одного урока. Лежит в `manifest.json`. */
export interface LessonManifest {
  version: number // версия этого формата; сейчас 1
  id: string // `<папка урока>/<имя файла без .md>`: `roadmap-python/01-py-setup`. Это же — папка результатов
  language: string // язык текста диктора: `ru`. В блоке не записан — приходит параметром разбора
  /** Откуда взято. Хэш — sha256 всего файла урока: не совпал с хэшем в озвучке или ролике — они устарели. */
  source: { path: string; sha256: string }
  header: VideoHeader
  scenes: Scene[]
  reels: Reel[]
}

// ───────────────────────────── 2. Озвучка ─────────────────────────────

/** Реплика — текст, который озвучивается одним файлом. Текст уже готов для голоса: без обратных кавычек. */
export interface VoiceLine {
  id: string // `lineId` сцены или куска рилса; он же — имя файла без расширения
  text: string
  language: string // как в манифесте: `ru`
}

/** Слово реплики и когда оно звучит. Формат `Caption` из `@remotion/captions`; время — от начала WAV реплики. */
export interface WordTiming {
  text: string // слово, как его видит зритель: из текста реплики, а не из словаря произношений
  startMs: number
  endMs: number
}

/** Готовый звук одной реплики. */
export interface VoiceClip {
  id: string // id реплики
  file: string // имя WAV-файла внутри папки озвучки: `scene-01.wav`
  seconds: number // длина звука. От неё считается длина сцены в ролике
  /** Метки слов от выравнивания (`--align`): по ним субтитры встают на голос. Нет — время показа по доле слов. */
  words?: WordTiming[]
}

/**
 * Провайдер озвучки (в задании — «поставщик»): тот, кто превращает реплики в звук. Слово то же, что у
 * исполнителей очереди sepia (`fakegen`, `comfy`), и роль та же: за одним интерфейсом — подставной и настоящий.
 * Реплики приходят пачкой, а не по одной: настоящая модель грузится в память десятки секунд, и делать это
 * на каждую реплику заново нельзя.
 */
export interface VoiceProvider {
  name: string // `silence`, `qwen3-tts`: попадает в имя папки и в voice.json
  /**
   * Всё, от чего зависит звук, кроме текста и языка: модель, хэш образца голоса. Уходит в ключ кэша фраз.
   * Поле обязательное, чтобы новый провайдер не мог забыть его и молча получить чужие фразы из кэша; у тишины — `{}`.
   */
  settings: Record<string, string>
  /**
   * `true` — провайдер читает текст сам (модель): реплика режется на фразы, к ним применяется словарь, готовые фразы
   * берутся из кэша, а провайдер получает фразы с ключом кэша вместо id. `false` — провайдер получает реплики целиком
   * с их id и пишет `<id>.wav` прямо в папку озвучки: тишине текст не нужен, а запись читает человек.
   */
  byPhrase: boolean
  /** Пишет по файлу `<id>.wav` на реплику в существующую папку `outDir` и возвращает клипы в порядке реплик. */
  synthesize(lines: VoiceLine[], outDir: string): Promise<VoiceClip[]>
  /** Только для `byPhrase`: пауза между фразами реплики, секунды, если озвучке не задана своя. Нет — 0,3. */
  pauseSeconds?: number
  /**
   * Только для `byPhrase`: фильтры ffmpeg (`-af`) на готовую реплику после склейки фраз — эквалайзер, громкость.
   * Кэш фраз они не трогают: фраза хранится сырой, реплика пересобирается из кэша при каждом запуске.
   */
  lineFilter?: string
}

/** Итог озвучки урока. Лежит в `voice.json` рядом с WAV-файлами. */
export interface VoiceTrack {
  version: number // сейчас 1
  lessonId: string // id урока из манифеста
  sourceSha256: string // хэш урока, с которого озвучено; рендер сверяет его с манифестом
  provider: string // имя провайдера
  clips: VoiceClip[]
}

/** Настройки Qwen3-TTS. Образец голоса — личные данные: файл настроек держат в `data/`, не в git. */
export interface QwenOptions {
  python: string // интерпретатор Python из окружения, где стоит пакет `qwen-tts`
  model: string // `Qwen/Qwen3-TTS-12Hz-1.7B-Base` или папка со скачанными весами
  refAudio: string // образец голоса для клонирования — путь к звуковому файлу
  refText: string // что сказано в образце, слово в слово
  device: string // `cuda:0`
}

/**
 * Настройки ESpeech-TTS-1 RL-V2 (русский F5-TTS): клон голоса по образцу, ударения RUAccent. Файл настроек — в `data/`,
 * не в git: образец голоса — биометрия, его путь ведёт за пределы репозитория.
 */
export interface EspeechOptions {
  python: string // интерпретатор окружения с пакетами `f5-tts` и `ruaccent`
  refAudio: string // образец голоса не длиннее 12 с, с паузой 0,3 с в конце
  refText: string // что сказано в образце, слово в слово
  nfe: number // шаги ODE: 64 — чище и медленнее, чем 32 из демо
  cfg: number // cfg_strength: 2,5
  speed: number // 0,92 — дикция отчётливее, чем у образца
  seed: number // зерно: без него каждый запуск — новый голос
  post: 'none' | 'clarity' // `clarity` — срез ниже 80 Гц, +2,5 дБ около 3 кГц, де-эссер, мягкий компрессор
}

/** Python для проверки распознаванием и выравнивания слов: окружение с `faster-whisper`, `jiwer`, `ctc-forced-aligner`. */
export interface SpeechTools {
  python: string
  device: string // `cpu` или `cuda`: модели маленькие, по умолчанию процессор — карта занята синтезом
}

/** Итог проверки одной реплики распознаванием (Whisper): что услышано и насколько это не то, что написано. */
export interface AsrLine {
  id: string // id реплики
  heard: string // что распознал Whisper, как есть
  cer: number // доля ошибок по буквам после нормализации (числа словами, без знаков, ё → е)
  missingRun: number // самая длинная серия слов текста подряд, которых нет в услышанном
  flag: boolean // cer > 0,05 или missingRun ≥ 3: реплику слушать и, может быть, переозвучить
}

/**
 * Запуск внешней программы: дождаться конца, при ненулевом коде — исключение. Через этот тип тесты
 * подменяют Python с моделью и браузер Remotion записью «что было бы запущено».
 */
export type RunCommand = (command: string, args: string[], cwd: string) => Promise<void>

// ───────────────────────────── 3. Профиль площадки ─────────────────────────────

/**
 * Куда пойдёт ролик: размер кадра, предел длины, безопасная зона. Данные, а не код: файл
 * `video/profiles/<id>.json`, как `pipelines/<имя>/pipeline.json` у графов.
 */
export interface PlatformProfile {
  id: string // имя файла без .json: `youtube-16x9`
  title: string // для человека: «YouTube, ролик 16:9»
  width: number // пиксели
  height: number
  fps: number
  maxSeconds: number | null // предел длины на площадке; null — не ограничиваем
  /** Безопасная зона: сколько пикселей от каждого края занято кнопками и подписями площадки. Текст туда не ставим. */
  safe: { top: number; right: number; bottom: number; left: number }
  pauseSeconds: number // тишина после каждой сцены
  captionWords: number // сколько слов самое большее в одном показе субтитров: в вертикали строка короче
  note: string // откуда цифры и когда проверены
}

// ───────────────────────────── 4. Фильм: свойства композиции Remotion ─────────────────────────────

/** Один показ субтитров. Кадры считаются от начала сцены; `to` — первый кадр, где фразы уже нет. */
export interface CaptionCue {
  text: string
  from: number
  to: number
  /** Кадр, с которого звучит каждое слово показа (по меткам `--align`); нет меток — нет и подсветки слова. */
  words?: number[]
}

/** Служебные подписи в кадре на языке ролика: текст в кадре — параметр, а не вшитая строка. */
export interface FrameLabels {
  scene: string // слово перед номером сцены: «Сцена»
  output: string // метка блока кода без языка — обычно это вывод терминала: «вывод»
  summary: string // заголовок кирпича «итог», если автор не дал свой: «Итог»
  quiz: string // надпись над кирпичом «вопрос»: «Проверь себя»
}

// ───────────────────────────── 4а. Кадр на месте иллюстрации ─────────────────────────────
// Колонка «Иллюстрация» — описание словами. Кадр из него рисует Remotion из закрытого набора видов: стрелки,
// этажи, карточки, чек-лист, два окна, дерево папок, вопрос. Без карты и без модели, один и тот же вход — один и тот
// же кадр. Картинка генератора (`image`) — опция для образов и аналогий, её готовит отдельная команда `npm run art`.
// Откуда кадр берётся — docs/video-pipeline.md, «Кадр вместо заглушки».

/** Цвет смысла: `ok` — зелёный «так», `fail` — красный «не так», `muted` — серое «молчит», `accent` — главное. */
export type ArtTone = 'ok' | 'fail' | 'muted' | 'accent'

/** Строка или узел кадра. Текст — как в уроке: кусок в `обратных кавычках` рисуется кодом. */
export interface ArtItem {
  text: string
  note?: string // подпись мельче под текстом: «один на машину»
  tone?: ArtTone
}

/**
 * Один кадр-«бит» сцены. Элементы внутри появляются по одному за первую половину бита — как «строки появляются по
 * одной» в описаниях. Место под все элементы занято с начала, поэтому кадр не прыгает.
 */
export type Art =
  | { kind: 'flow'; nodes: ArtItem[]; over?: ArtItem; caption?: string } // стрелки слева направо; `over` — блок сверху со стрелкой к последнему узлу
  | { kind: 'layers'; title?: string; layers: ArtItem[]; caption?: string } // этажи сверху вниз: что внутри чего
  | { kind: 'cards'; cards: ArtItem[]; stack?: boolean; caption?: string } // карточки в ряд (`stack` — столбиком): `text` — заголовок, `note` — пояснение
  | { kind: 'checklist'; title?: string; rows: { text: string; value: string; tone: ArtTone }[]; caption?: string } // строка — ответ
  | { kind: 'compare'; panels: ArtPanel[]; between?: string; caption?: string } // два окна рядом; `between` — подпись между ними
  | { kind: 'tree'; title?: string; entries: ArtItem[]; caption?: string } // дерево папок: отступ — два пробела в начале `text`
  | { kind: 'question'; text: string; answer?: string; tone?: ArtTone } // карточка-вопрос; `answer` проявляется во второй половине
  | { kind: 'terms'; terms: string[] } // запасной кадр из описания: ключевые слова сцены крупно
  | { kind: 'image'; file: string; prompt?: string; seed?: number; caption?: string } // картинка генератора (путь б)

/** Окно в `compare`: заголовок, строки (команды, вывод) и итог внизу. */
export interface ArtPanel {
  title: string
  lines: ArtItem[]
  verdict?: ArtItem
}

/**
 * Раскадровка урока — файл `art.json`: сцена → один или несколько битов. Сцена без записи получает кадр, выведенный
 * из её описания (`deriveArt`). Пишет файл человек или агент по колонке «Иллюстрация»; рисует его код.
 * `image.file` — путь внутри папки `art/` рядом с файлом раскадровки.
 */
export interface LessonArt {
  version: number // сейчас 1
  lessonId: string // id урока: раскадровка от чужого урока — ошибка, а не тихо чужие кадры
  scenes: Record<string, Art | Art[]> // ключ — номер сцены строкой: «1», «2»…
}

/** Сцена, готовая к показу: все длины уже в кадрах, компоненту остаётся только нарисовать. */
export interface FilmScene {
  number: number
  title: string
  illustration: string // описание словами: по кускам в `…` подсвечиваются строки кода
  art: Art[] // кадр на месте иллюстрации: биты делят сцену поровну; `image.file` — уже путь в public-папке рендера
  code: CodeBlock[]
  audio: string | null // имя файла в папке озвучки; null — сцена без звука (предпросмотр в Studio)
  durationInFrames: number // звук + пауза профиля, в кадрах
  captions: CaptionCue[] // покрывают звук без дыр; на паузе субтитров нет
}

/**
 * Свойства единственной композиции `Film`. Ролик 16:9 и рилс 9:16 — одна и та же композиция с разными
 * свойствами: размер кадра и длину она берёт отсюда (`calculateMetadata`), а не из кода.
 * Именно `type`, а не `interface`: Remotion требует от свойств `Record<string, unknown>`, интерфейс под это
 * не подходит. Внутри только то, что переживает JSON: свойства уходят в рендер файлом.
 */
export type FilmProps = {
  lessonId: string
  title: string // первое название ролика из шапки или первое название рилса
  language: string
  labels: FrameLabels
  overlay: string | null // «Подпись на экране» рилса — висит весь рилс; у длинного ролика null
  profile: PlatformProfile
  scenes: FilmScene[]
  // Только для проверки раскладки (video:check): кадр сам меряет, что вылезло или обрезано, и пишет в консоль
  // браузера (src/remotion/probe.ts). В ролик не попадает: рендер ролика это поле не ставит.
  probe?: boolean
}

/** Что собрать: длинный ролик из всех сцен или один рилс из таблицы нарезки. */
export interface FilmRequest {
  manifest: LessonManifest
  voice: VoiceTrack
  profile: PlatformProfile
  reel: number | null // null — ролик из всех сцен по порядку; число — рилс с этим номером
  art?: LessonArt | null // раскадровка; нет — каждый кадр выводится из описания сцены
}

/** Один рендер. Все пути абсолютные. */
export interface RenderJob {
  props: FilmProps
  audioDir: string // папка озвучки: отдаётся Remotion как public-папка, из неё `staticFile()` берёт WAV
  propsFile: string // сюда пишутся свойства; по этому же файлу человек открывает Studio или снимает стоп-кадр
  outFile: string // итоговый .mp4
}

// ───────────────────────────── 5. Сборка целиком ─────────────────────────────

/** Просьба «сделай из урока ролик и рилс». */
export interface MakeRequest {
  lessonFile: string // абсолютный путь к уроку; он же пишется в манифест, чтобы урок потом можно было найти
  language: string
  provider: VoiceProvider
  videoProfile: PlatformProfile
  reelProfile: PlatformProfile
  reel: number // номер рилса из таблицы нарезки
  workRoot: string // корень результатов: `<репозиторий>/data/video`
  asr?: SpeechTools // проверить озвучку распознаванием: `asr.json` рядом с voice.json
  align?: SpeechTools // выровнять слова: метки слов в voice.json, субтитры встают на голос
  artFile?: string // раскадровка; по умолчанию `<workRoot>/<id урока>/art.json`, если он есть
}

/** Где что легло. Раскладка папки урока — docs/video-pipeline.md. */
export interface MakeResult {
  dir: string // `<workRoot>/<id урока>`
  manifestFile: string
  voiceFile: string
  videoFile: string
  reelFile: string
  asr: AsrLine[] | null // итог проверки распознаванием; null — её не просили
}

// ───────────────────────────── 6. Функции: кто что реализует ─────────────────────────────
// Реализация объявляется с этим типом — `export const parseVideoBlock: ParseVideoBlock = …`, — тогда
// расхождение с контрактом ловит `npm run typecheck`, а не сборщик глазами.

/** `src/parse/block.ts`. Чистая функция. Формат нарушен — исключение с русским текстом и местом («сцена 2: …»). */
export type ParseVideoBlock = (markdown: string, options: { path: string; language: string }) => LessonManifest

/** `src/voice/lines.ts`. Реплики урока: все сцены по порядку, затем обрезанные куски рилсов по порядку таблицы. */
export type VoiceLines = (manifest: LessonManifest) => VoiceLine[]

/** `src/voice/silence.ts`. Тишина нужной длины: слова / 2,2 секунды. Работает без модели и без карты. */
export type SilenceProvider = () => VoiceProvider

/** `src/voice/qwen.ts`. Qwen3-TTS через отдельный скрипт на Python; `run` подменяется в тестах. */
export type QwenProvider = (options: QwenOptions, run?: RunCommand) => VoiceProvider

/**
 * `src/voice/recording.ts`. Живой голос: владелец начитывает реплики сам и кладёт в `dir` по файлу `<id реплики>.wav`,
 * `.m4a` или `.mp3`; ffmpeg приводит их к WAV рендера. `run` подменяется в тестах.
 */
export type RecordingProvider = (dir: string, run?: RunCommand) => VoiceProvider

/** `src/voice/espeech.ts`. ESpeech через отдельный скрипт на Python; `run` подменяется в тестах. */
export type EspeechProvider = (options: EspeechOptions, run?: RunCommand) => VoiceProvider

/** `src/voice/asr.ts`. Распознать каждую реплику и сравнить с текстом; пишет `asr.json` в папку озвучки. */
export type CheckVoice = (lines: VoiceLine[], track: VoiceTrack, audioDir: string, tools: SpeechTools, run?: RunCommand) => Promise<AsrLine[]>

/**
 * `src/voice/align.ts`. Метки слов каждой реплики по известному тексту (MMS forced aligner): возвращает озвучку
 * со словами и перезаписывает `voice.json`. Слова — из текста реплики, их столько же, сколько в субтитрах.
 */
export type AlignVoice = (lines: VoiceLine[], track: VoiceTrack, audioDir: string, tools: SpeechTools, run?: RunCommand) => Promise<VoiceTrack>

/** `src/voice/lesson.ts`. Озвучить урок: создать `outDir`, позвать провайдера, записать `voice.json`. */
export type VoiceLesson = (manifest: LessonManifest, provider: VoiceProvider, outDir: string) => Promise<VoiceTrack>

/** `src/film/plan.ts`. Чистая функция: манифест + озвучка + профиль → свойства композиции. */
export type PlanFilm = (request: FilmRequest) => FilmProps

/** `src/film/plan.ts`. Длина фильма в кадрах — сумма сцен. Её же зовёт `calculateMetadata` в браузере. */
export type FilmFrames = (props: FilmProps) => number

/** `src/art/derive.ts`. Чистая функция: кадр из описания иллюстрации, когда раскадровки для сцены нет. */
export type DeriveArt = (illustration: string) => Art[]

/** `src/art/check.ts`. Проверить раскадровку, прочитанную из JSON: ошибка называет сцену и поле. */
export type CheckLessonArt = (value: unknown, lessonId: string) => LessonArt

/** `src/film/render.ts`. Записать `propsFile` и позвать `remotion render`; `run` подменяется в тестах. */
export type RenderFilm = (job: RenderJob, run?: RunCommand) => Promise<void>

/**
 * `src/make.ts`. Вся цепочка: разбор → озвучка → план ролика и рилса → два рендера. `run` уходит в `renderFilm`.
 * Оба плана считаются до первого рендера: ошибка в номере рилса не должна стоить минут рендера ролика.
 */
export type MakeVideo = (request: MakeRequest, run?: RunCommand) => Promise<MakeResult>

// ───────────────────────────── 7. Проверка перед публикацией ─────────────────────────────
// Готовый ролик сверяется с правилами до того, как владелец понесёт его на площадку. Скрипт не публикует и в
// аккаунты не ходит: он говорит «стоп» или «можно к листу владельца». Пороги и откуда они — src/check/rules.ts.

/** `ok` — правило выполнено; `warn` — посмотреть глазами, публиковать можно; `fail` — стоп, ролик не выходит. */
export type Verdict = 'ok' | 'warn' | 'fail'

/** Итог одной проверки одного файла. */
export interface Finding {
  check: string // короткое имя проверки: «формат», «тишина», «личное»
  verdict: Verdict
  detail: string // что именно нашлось, с местом: «сцены 3, 7: тишина»; при `ok` — измеренное значение
}

/** Что ffprobe знает о файле. */
export interface MediaFacts {
  width: number
  height: number
  fps: number
  seconds: number // длина контейнера
  videoCodec: string // `h264`
  pixelFormat: string // `yuv420p`: другой формат телефоны и площадки показывают не все
  audioCodec: string | null // null — в файле нет звуковой дорожки
  tags: Record<string, string> // метаданные контейнера и дорожек: сюда могут утечь имя, путь, программа
}

/** Что ffmpeg услышал в звуке файла. */
export interface AudioFacts {
  lufs: number | null // интегральная громкость по EBU R128; null — дорожки нет
  truePeak: number | null // истинный пик, dBTP
  silences: { start: number; end: number }[] // отрезки тишины, секунды от начала файла
}

/** Стоп-кадр сцены: сколько пикселей в полях за безопасной зоной не похожи на фон кадра. */
export interface MarginProbe {
  scene: number
  second: number
  stray: { top: number; right: number; bottom: number; left: number }
}

/**
 * Находка проверки раскладки в одном стоп-кадре (src/remotion/probe.ts): текст или рамка за безопасной зоной
 * (`zone`), обрезаны коробкой (`clip`), подсвеченная строка терминала уехала из окна (`key`) или код не влез даже
 * самым мелким шрифтом (`code` — обрезка задумана, с затуханием, но строк зритель не увидит).
 */
export interface LayoutIssue {
  kind: 'zone' | 'clip' | 'key' | 'code'
  what: string // начало текста элемента: «отправки не было», или «рамка» без текста
  side: 'top' | 'right' | 'bottom' | 'left'
  px: number // на сколько пикселей вылезло
}

/** Стоп-кадр для проверки раскладки и что в нём нашлось. */
export interface LayoutProbe {
  scene: number
  frame: number // кадр ролика
  second: number
  issues: LayoutIssue[]
}

/** Строка истории публикаций `ledger.csv`. Лишние столбцы файла проверка не читает. */
export interface LedgerEntry {
  date: string // `2026-12-19` — день выхода
  kind: 'video' | 'reel' // длинный ролик или короткий
  lesson: string // id урока: `roadmap-python/01-py-setup`; пусто — не из видео-линии
  title: string // название, с которым вышло
}

/** Проверка одного готового файла из `out/`. */
export interface FileReport {
  file: string // путь к mp4
  name: string // имя без .mp4: `youtube-16x9`, `reels-9x16-reel-1`
  kind: 'video' | 'reel'
  findings: Finding[]
}

// ───────────────────────────── 8. Кирпичи: готовые сцены вместо карточки ─────────────────────────────
// Кирпич — заготовка сцены Remotion, которую блок «Для видео» вызывает блоком кода с языком `кирпич <имя>`:
//
//   ```кирпич терминал worker@home        ← после имени — заголовок окна (можно без него)
//   12:03:04 воркер взял задачу 12        ← содержимое — данные кирпича, свои у каждого имени
//   ```
//
// Разбор блока при этом не меняется: язык и текст и так лежат в `CodeBlock`. Новое — только проверка содержимого
// при разборе (ошибка с местом «сцена 2: кирпич …») и то, что кадр рисует кирпич вместо карточки и кода.
// Формат содержимого и примеры — docs/video-bricks.md.

/** Строка лога для кирпича «терминал». */
export interface LogLine {
  /** Секунды от первой метки лога, если в начале строки была метка времени; null — метки нет. */
  seconds: number | null
  stamp: string | null // метка для показа: `12:03:04` (дата и доли секунды отброшены — экран телефона узкий)
  text: string // строка без метки, как в логе
  command: boolean // строка начинается с `$ ` — её «набирают» по буквам, а не выводят разом
}

/** Кирпич «терминал»: настоящий лог печатается в окне терминала по своим меткам времени. */
export interface TerminalBrick {
  kind: 'терминал'
  title: string | null // заголовок окна из строки языка
  lines: LogLine[]
}

/** Кирпич «счётчик»: сколько задач ушло на карту и сколько картинок вышло; сбой посередине. */
export interface CounterBrick {
  kind: 'счётчик'
  sent: { label: string; total: number } // «отправлено на карту: 21»
  images: { label: string; total: number } // «картинок: 20»
  /** «сбой: 12 kill -9» — после 12-й готовой картинки воркер убит, одна задача в это время на карте; null — без сбоя. */
  failure: { after: number; label: string } | null
  result: string | null // «итог: +1 лишняя задача» — подпись под числами в конце; null — без подписи
}

// Кирпичи-сцены из шаблонов lantern: схема, сравнение, шаги, итог, вопрос, код. У каждого — шаги, которые появляются
// по одному: поровну по голосу, а если у реплики есть метки слов (`--align`) и у шага стоит `@слово` — на этом слове.

/** Пункт кирпича: строка текста и слово диктора, на котором он появляется (`@слово`); null — без привязки. */
export interface BrickItem {
  text: string
  word: string | null
}

/** Узел схемы: `узел: id "подпись" x y`. x — столбец, y — строка, числа любые: схема растягивается на кадр. */
export interface DiagramNode {
  id: string
  label: string
  x: number
  y: number
}

/** Кирпич «схема»: узлы проявляются по шагам, стрелка — когда видны оба её конца; `цикл` — бегущая подсветка. */
export interface DiagramBrick {
  kind: 'схема'
  nodes: DiagramNode[]
  edges: { from: string; to: string; label: string | null }[]
  steps: { nodes: string[]; word: string | null }[] // без строк `шаг:` — узел за узлом в порядке объявления
  loop: string[] // узлы цикла по порядку; пусто — без подсветки
}

/** Кирпич «сравнение»: два столбца. `verdict` — «плохо / хорошо» (✕ красным и ✓ зелёным), иначе два равных варианта. */
export interface CompareBrick {
  kind: 'сравнение'
  verdict: boolean
  left: { title: string; items: BrickItem[] }
  right: { title: string; items: BrickItem[] }
}

/** Кирпич «шаги»: нумерованный список, пункты по одному. */
export interface StepsBrick {
  kind: 'шаги'
  items: BrickItem[]
}

/** Кирпич «итог»: выводы урока крупно, по одному. */
export interface SummaryBrick {
  kind: 'итог'
  title: string | null // заголовок из строки языка; null — подпись кадра `labels.summary`
  items: BrickItem[]
}

/** Кирпич «вопрос»: вопрос и варианты; после голоса — пауза на ответ с отсчётом, потом верный вариант зелёным. */
export interface QuizBrick {
  kind: 'вопрос'
  question: string
  options: BrickItem[]
  answer: number // номер верного варианта с нуля
  pause: number // секунды паузы на ответ после голоса: сцена на столько длиннее
}

/** Шаг кирпича «код»: строки `from..to` (с единицы) подсвечены, `note` — крупная подпись под кодом. */
export interface CodeStep {
  from: number
  to: number
  note: string | null
  word: string | null
}

/** Кирпич «код»: код крупно, строки подсвечиваются по шагам, остальные приглушены. */
export interface CodeBrick {
  kind: 'код'
  lang: string | null // язык из строки: `кирпич код python`
  lines: string[]
  steps: CodeStep[]
}

export type Brick = TerminalBrick | CounterBrick | DiagramBrick | CompareBrick | StepsBrick | SummaryBrick | QuizBrick | CodeBrick

/** `src/film/bricks.ts`. Кирпич из блока кода; не кирпич — null; кирпич с ошибкой в содержимом — исключение. */
export type ParseBrick = (block: CodeBlock) => Brick | null
