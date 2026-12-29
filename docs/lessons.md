# Чему учит sepia — урок → где в коде → что смотреть

Карта для чтения кода с уроками атласа под рукой. Уроки — в `~/Desktop/Projects/atlas/learn/`, путь ниже от этой
папки. «Готово» — уже есть в коде и проверено; «впереди» — шаг пути, который ещё не сделан.

Как читать: открыл урок → прочитал «Как это устроено» → открыл файл из таблицы → нашёл названную строку →
объяснил себе вслух, зачем она. Не объясняется — спроси Claude, это и есть вопрос с собеседования.

## 1. Долгие задачи: ядро курса agent-execution

| Урок | Где в sepia | Что смотреть | Статус |
|---|---|---|---|
| `agent-execution/01-run-state-machine` | `server/src/lease.ts` | `claim`: `FOR UPDATE SKIP LOCKED LIMIT 1`; `finish`: условие `lease_owner = $2 AND attempt = $3` — защита от опоздавшего воркера | готово, [разбор](steps/01-queue-and-lease.md) |
| то же | `server/src/runs.ts` → `createRun` | прогон и все шаги одной транзакцией; ключ шага `<прогон>:<шаг>` пишется заранее | готово |
| то же | `server/src/worker.ts` → `runOne` | пульс каждую треть аренды; `alive()` — работа бросается, если аренду забрали | готово |
| `agent-execution/02-no-duplicates` | `server/src/execute.ts` → `startOrReconcile`; `stepid.ts` | номер задачи из ключа шага пишется до отправки; сначала спросить ComfyUI, потом слать; нечем доказать — `unknown` | готово, [разбор](steps/02-no-duplicates.md) |
| то же | `docs/notes.md` | живые цифры: 21 отправка на 20 картинок, дубль не виден по файлам | готово |
| `agent-execution/03-checkpoints-resume` | `server/src/execute.ts` → `planOnce`, `executeSteps`; `guard.ts` → `placeOnce` | план имён — шаг журнала (`seq 0`): недетерминированное считается один раз; щель между «файл лёг» и «шаг записан»; сверка вида шага; тест с сорока `kill -9` | готово, [разбор](steps/03-resume-after-crash.md) |
| `agent-execution/04-cancel-progress`, первая половина | `server/src/runs.ts` → `requestCancel`; `worker.ts` → `runOne`; `execute.ts` → `stopAtProvider`; `lease.ts` → `finishCancelled` | три слоя «Стоп»: флаг и статус в базе, воркер сам читает флаг, задача гасится по номеру; итог шага — из ответа ComfyUI; гонку «стоп» и «готово» решает условное обновление | готово, [разбор](steps/04-stop.md) |
| то же, вторая половина | `server/src/runs.ts` → `addEvent`; `server/src/eventstream.ts` → `streamRunEvents` | замок строки прогона перед вставкой события: номера идут в порядке коммитов; поток отдаёт `id > N`, продолжение по `Last-Event-ID`; процент — в поток без номера, мимо таблиц | готово, [разбор](steps/04b-event-stream.md) |
| `agent-execution/05-execution-boundaries` | `server/src/lease.ts` → `reserve`, `useApproval`, `parkForApproval`, `writeStep`; `runs.ts` → `approveRun`; `estimate.ts` | бронь одним `UPDATE` с условием и проверкой числа строк; расчёт по факту — пересчётом; согласие на отпечаток запуска (пайплайн, граф, параметры, файлы), с потолком цены и сроком, одноразовое, сверяется при ответе и при старте; арендаторов и RLS нет — владелец один | готово, [разбор](steps/05-boundaries.md) |
| то же | `server/src/quote.ts` → `notJson`; `execute.ts` → `offCard`, `costOf` | чужой ввод — данные, а не команда: описание ролика только JSON-объектом и мимо argv; лимит считает секунды карты, а не процессора | код и тесты на подделке, [разбор](steps/10-film.md) |
| то же | `unity/src/scene.ts` → `parseScene`; `unity/src/project.ts` → `findProject` | чужой ввод называет имя, а что за ним — решает владелец на диске: проект, сцена и редактор из запроса путём не приходят | ✅ 29.12.2026, [разбор](steps/10b-unity.md) |
| `agent-execution/06-failed-runs` | `server/src/failures.ts` → `failureOf`; `execute.ts` → `writeFailed`; `server/src/journal.ts`; `server/test/failures.test.ts` | вид сбоя из закрытого списка у шага, его проверяет база; пять чисел: доля без остановленных, цена выполненного со всеми тратами, p50/p95 ближайшим рангом; две регрессии на настоящих сбоях проверяют итог, а не путь; ложный успех не ловится | готово, [разбор](steps/06-failures.md) |

## 2. База и очередь

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-data/05-job-queues` | `lease.ts` | очередь на таблице вместо брокера; почему брокер тут не нужен | готово |
| `roadmap-foundations/06-sql-postgres` | `lease.ts`, `runs.ts` | транзакции, `CTE ... UPDATE ... RETURNING`, `pg_advisory_xact_lock` — замок «одна карта — один прогон» | готово |
| то же | `runs.ts` → `RUN_SELECT` | место в очереди и число готовых шагов считает база одним запросом | готово |
| то же | `server/src/db.ts` → `migrateUntilReady` | сервер стартует раньше базы: повтор с растущей паузой 1 → 30 с; `/ready` отвечает 503 | готово |

## 3. Сервер и API

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-foundations/05-http-apis` | `server/src/app.ts` | один формат ошибки на все отказы; 201/404/409/501/503 по смыслу; адреса и на корне, и под `/api` | готово |
| то же | `server/src/files.ts` → `parseRange` | заголовок `Range`, ответ 206: так браузер перематывает видео | готово |
| `roadmap-foundations/08-typescript` | `shared/types.ts` | один контракт данных на сервер и фронт; Node 24 запускает `.ts` без сборки | готово |
| то же | `server/src/pipelines.ts` | проверка описаний через zod: сломанный пайплайн — сообщение, а не падение сервера | готово |
| `roadmap-foundations/04-testing` | `server/test/` | тесты на настоящем PostgreSQL во временной базе; подставной ComfyUI вместо настоящего; `kill -9` настоящего процесса в тесте; регрессия на каждый живой сбой (`gate-db-restart`, `listen`, «прогон без загруженного файла») | готово, 309 тестов сервера и 260 интерфейса (06.12) |
| `ai-native-engineer/04-mcp-server` | `server/src/mcp.ts` → `buildMcp`, `guarded`, `priced`, `ring`; `server/src/mcp-main.ts` | MCP на stdio как ещё один клиент HTTP API, а не путь в базу; `ToolError` — причина модели, остальное — общая фраза (в TS SDK это пишется руками); строгие схемы; инструмента согласия нет, лимит только вниз; ожидание по 50 с с курсором в аргументах — сервер без состояния; данные отделены от наших фраз | готово, [разбор](steps/07-mcp.md) |

## 4. Безопасность

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-security/01-appsec` | `server/src/uploads.ts` | zip: запись с `..` или абсолютным путём пропускается — выйти из папки нельзя; лимиты размера и числа файлов; видео пишется потоком | готово |
| то же | `server/src/naming.ts` → `validateDir` | папка результата: без `..`, без `/` в начале, без управляющих символов | готово |
| то же | `server/src/guard.ts`, `server/src/roots.ts` | путь через `realpath` и проверка границы корня, запись с `O_EXCL`, корни из файла владельца; [шаг 1г](steps/01d-paths-guard.md) | готово |
| то же | `server/src/browse.ts`, `fsitems.ts`, `app.ts` → `/fs/*` | проводник и входы `fs:` целиком через `guard.ts`: ссылка наружу не показывается и не отдаётся, `ro` проверяет код; [шаг 1д](steps/01e-folders.md) | готово |
| `roadmap-security/06-model-supply-chain` | `docs/style.md`, разговор 02.12 | модели только `.safetensors` или проверенные `torch.load(weights_only=True)`; хэш сверяется с Hugging Face; чужие ноды ComfyUI читаются до установки | практика, не код |
| `roadmap-security/04-agent-permissions` | `server/src/runs.ts` → `approveRun`; `lease.ts` → `useApproval`; `server/src/mcp.ts` | согласие — на отпечаток запуска, одноразовое, со сроком (шаг 5); у агента через MCP инструмента согласия нет, лимит он только опускает (шаг 7); граница пока держится в MCP, ключей у API нет; общий шлюз разрешений — проект sluice | готово, шаги 5 и 7 |

## 5. Видеокарта и модели

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-ml/09-gpu-basics` | `lease.ts` (`exclusive`), `docs/steps/01b-first-real-upscale.md` | почему одна карта — один прогон; кто сколько памяти ест | готово |
| то же | `ops/upscale-stream.py` | `channels_last` и `torch.compile`: 0,73 → 1,39 кадра/с на той же модели; fp16 | готово |
| `roadmap-ml/07-local-models` | `server/src/providers/comfy.ts` | ComfyUI как провайдер: загрузить файл, поставить граф, ждать историю, забрать файл | готово |
| то же | `pipelines/rtx-upscale-image`, `rtx-upscale-video`; `ops/clip-metrics.py`; `docs/notes.md` | RTX VSR: в 30 раз быстрее ESRGAN при том же мерцании; все варианты апскейла измерены одной линейкой (резкость — дисперсия лапласиана, мерцание — разница кадров) | готово |
| `roadmap-ml/09-gpu-basics`, `linux-for-agents/02-strict-bash` | `server/src/gate.ts`, `gate-main.ts` | ComfyUI по требованию: gate поднимает свою службу, гасит по лестнице простоя (освободить память через 2 мин, остановить через 20); один gate на машину — advisory lock, после перезапуска базы берётся снова | готово, [разбор](steps/03-gate-and-comfy-lifecycle.md) |
| `roadmap-ml/08-inference-serving` | `ops/upscale-stream.py` | потоковая обработка: ffmpeg → карта пачками → ffmpeg, память не растёт с длиной ролика | готово |
| `roadmap-ai-native/30-multimodal` | `pipelines/style-edit`, `server/src/effective.ts` | правка картинки по инструкции; пресеты: «по умолчанию ← параметры ← стиль ← файл шага» | готово |

## 6. Интерфейс

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-foundations/08-typescript` | `web/src/shared/api/` | один интерфейс `Api`, две реализации: подделка и настоящий сервер; `stages.ts` — что уже живое | готово |
| `roadmap-ai-native/29-streaming-ui` | `web/src/shared/api/http.ts` → `subscribe`; `server/src/eventstream.ts` → `streamRunEvents` | поток событий через `EventSource`; сервер отдаёт события с `id`, продолжение по `Last-Event-ID`, процент — мимо таблиц | готово, [разбор](steps/04b-event-stream.md) |
| — (архитектура фронта) | `web/src/{app,pages,widgets,features,entities,shared}` | слои Feature-Sliced Design; тест следит, чтобы слой не импортировал верхний | готово |

## 7. Эксплуатация

| Урок | Где | Что смотреть | Статус |
|---|---|---|---|
| `roadmap-devops/02-compose` | `docker-compose.yml` | PostgreSQL 18 только на `127.0.0.1`, том, проверка здоровья; `init: true` — процесс №1 tini, а не Postgres (иначе чужой `psql` с кодом 2 перезапускал базу); Collector под профилем `obs` | готово |
| `roadmap-devops/07-opentelemetry` | `server/src/telemetry.ts`, `metrics.ts`; `execute.ts` → `executeRun`, `inStep`, `mustWrite`; `runs.ts` → `createRun`; `ops/otel/collector.yaml` | SDK только по `OTEL_EXPORTER_OTLP_ENDPOINT`, иначе пустой API; захват прогона — своя трасса со span link на создание, `traceparent` в `run.queued`; сбой — ERROR с `error.type` из `FAILURES`, «Стоп» и «нет ComfyUI» — события; метки метрик без номера прогона; Collector: описать exporter ≠ включить | готово, [разбор](steps/08-observability.md) |
| `linux-for-agents/02-strict-bash`, `03-env-secrets` | `ops/start.sh`, `ops/install.sh` | `--print` и `--dry-run`; отказ запускаться от root; адреса из `tailscale ip`, а не из файла | готово |
| `roadmap-devops/01-docker`, `03-cicd`, `04-kubernetes` | — | проект reef разворачивает sepia | впереди, reef |

## С чего начать

1. `steps/01-queue-and-lease.md` + урок 01 + `lease.ts` целиком (143 строки).
2. `steps/01b-first-real-upscale.md` + `notes.md` — опыт с убитым воркером.
3. Урок 02 и строка `submit(wf) // ← наивно` в `execute.ts` — это и есть следующий шаг.
