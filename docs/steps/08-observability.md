# Шаг 8. Наблюдаемость: трассы прогона и метрики карты

Порядок файла: теория → урок → что сделано и как. Вход — шаг 6: у каждого упавшего шага есть вид сбоя, а журнал
считает пять чисел по базе. Но журнал отвечает «сколько», а не «где ушло время этого прогона». Вопрос «почему этот
апскейл шёл две минуты» отвечать было нечем. Здесь у каждого прогона появляется трасса с фазами шага, у карты —
метрики. Всё это уходит по OpenTelemetry в Collector и включается одной переменной окружения.

## 1. Теория

### Метрика говорит «что», трасса — «где»

Метрика — число во времени: сколько секунд карты ушло на шаг, сколько шагов упало, сколько занято памяти. По ней
видно, что стало хуже. Трасса — один прогон по шагам: бронь 5 мс, загрузка входа 6 мс, ожидание ComfyUI 6 с, сбор
результата 2 мс. По ней видно, где именно. Журнал шага 6 — третий взгляд, по базе: он знает итоги, но не фазы.

### Прогон — не HTTP-запрос: ссылка вместо родителя

Урок строит трассу из одного запроса: родитель открыт, дети внутри, все закрываются за секунды. Прогон sepia
живёт иначе. Сервер создаёт его за миллисекунды. Воркер берёт его позже, иногда через часы, если очередь длинная.
Прогон можно отпустить и взять снова (нет ComfyUI, «Играю», смерть воркера), и каждая попытка — свой захват.

Если делать захват дочерним спаном создания, получится трасса, которая длится сутки, и у одного родителя будут
десять «детей», которые начались после его конца. Поэтому захват — своя трасса. Корень `sepia.run` несёт **ссылку**
(span link) на спан создания. Это механизм из конвенций для очередей: сообщение положили, его взяли, и между двумя
трассами есть связь «отсюда пришло».

Контекст создания должен дожить до воркера. Урок говорит: «для очередей контекст кладут в заголовки сообщения».
Сообщение здесь — строка прогона, а заголовок — событие `run.queued`. Сервер кладёт в его `payload` поле
`traceparent` по W3C. Новой колонки нет.

### Что ошибка, а что ход дел

В JS исключением выражается всё: и сбой, и обычный ход дел. Шаг 6 развёл эти случаи. Трасса обязана развести их
так же, иначе в просмотрщике всё станет красным, и красное перестанет что-то значить:

| Что случилось | В спане |
|---|---|
| шаг `failed` | статус ERROR, `error.type` — вид сбоя из закрытого списка (`out_of_memory`, `input_too_large`, …) |
| прогон, в котором упали шаги | корень ERROR, `error.type = step_failed`; только неизвестные исходы — `outcome_unknown` |
| «Стоп» | событие `sepia.stop`, исход `cancelled` |
| ждёт согласия | событие `sepia.run.waiting_approval`, исход `waiting_approval` |
| ComfyUI не отвечает | событие `sepia.comfy.unreachable`, исход `waiting_comfy` |
| «Играю», потеря аренды, шаг погашен по сроку, исход неизвестен | события `sepia.run.paused`, `sepia.lease.lost`, `sepia.step.deadline`, `sepia.step.unknown` |

Шаг, погашенный по сроку, всё же `failed` с видом `deadline`, и его спан красный. Событие — у фазы, в которой срок
вышел. Шаг `unknown` не красный: это не сбой, а «решает человек». Он виден по атрибуту `sepia.step.status = unknown`
и в счётчике сбоев под `outcome_unknown`, как в журнале.

### Метки метрик — только с малым числом значений

У каждой комбинации меток свой ряд во времени. Метка «номер прогона» дала бы ряд на каждый прогон. База метрик
растёт без пользы, а для одного прогона уже есть трасса. Поэтому метки здесь — пайплайн, статус шага, вид сбоя,
состояние исполнителя. Десятки значений, не тысячи.

### Выключено — значит пустой API, а не `if`

Код sepia открывает спаны и считает всегда, через API OpenTelemetry. Пока SDK не включён, API отдаёт пустышки:
спан ничего не пишет, счётчик ничего не считает. Значит, «выключено» — это не `if (telemetry)` в каждом месте, а
пустая реализация того же API. Сам SDK грузится динамическим `import`, только если задан
`OTEL_EXPORTER_OTLP_ENDPOINT`. Без переменной в процессе нет ни его модулей, ни соединений, ни строки в логе.

### Collector между процессами и хранилищем

Процессы sepia шлют всё в Collector по OTLP/HTTP на `127.0.0.1:4318`. Куда дальше, решает его конфиг: сейчас —
в его же лог (exporter `debug`), потом — в Jaeger или куда угодно. Смена хранилища — правка YAML, а не трёх
процессов.

## 2. Урок

Урок: [atlas/learn/roadmap-devops/07-opentelemetry.md](../../../atlas/learn/roadmap-devops/07-opentelemetry.md).

### Ответь себе — и сверь

Два вопроса из «Объясни сам» урока, ответы — на sepia.

1. **Почему сервис шлёт данные в Collector, а не напрямую в Jaeger, и что сломается, если exporter описан, но не
   назван в `service.pipelines`?** Процессы sepia отдают данные соседу на `127.0.0.1` и возвращаются к работе.
   Пачки, повторы, раздачу в несколько хранилищ берёт Collector. Jaeger сейчас не скачан. Когда владелец его поднимет,
   поменяется одна строка в `ops/otel/collector.yaml`, а не код сервера, воркера и gate. Если exporter описан, но
   не назван в конвейере, он молчит без единой ошибки. Ровно так в нашем конфиге и лежит `otlp_grpc/jaeger`:
   описан, а в `pipelines.traces.exporters` стоит только `debug`. Проверено: `otelcol validate` проходит, Collector
   стартует и пишет только в свой лог.
2. **Ночью CPU 90%, а пользователи ничего не заметили. Почему по этому не будить, а по доле ошибок — будить?**
   CPU — причина, а не симптом. У sepia то же с картой: занятая память — норма, пока идёт апскейл. Симптом здесь —
   то, что чувствует человек: шаги падают (`sepia.step.failures` растёт), шаг считается дольше обычного (хвост
   `sepia.step.gpu.duration`), прогоны стоят (`sepia.executor.status` долго `failed`). Будить стоит по ним. Память
   карты и очередь ComfyUI — на графики для разбора. Сами алерты не настроены: Prometheus и Grafana не подняты
   (ниже).

### Соответствие урока и кода

Код урока — на Python, здесь — TypeScript.

| Урок | Здесь |
|---|---|
| `TracerProvider(resource=Resource.create({"service.name": "assistant"}))` | `startTelemetry` (`server/src/telemetry.ts:49`): `defaultResource().merge(resourceFromAttributes({ 'service.name', 'host.name', 'service.instance.id' }))` (`:73`). Три имени: `sepia-server`, `sepia-worker`, `sepia-gate`. У воркера `service.instance.id` — его имя в аренде |
| `BatchSpanProcessor(OTLPSpanExporter())` — адрес из `OTEL_EXPORTER_OTLP_ENDPOINT` | `new BatchSpanProcessor({ exporter: spans })` (`:81`), экспортёр `OTLPTraceExporter` сам читает переменную и дописывает `/v1/traces` |
| `trace.set_tracer_provider(provider)`, `get_tracer("assistant")` | `trace.setGlobalTracerProvider(tp)` (`:86`), трейсер берётся заново на каждый спан — `tracer()`. Закэшированный пережил бы выключение и писал бы в старый SDK |
| `with tracer.start_as_current_span(...)` — `with` закроет спан и при исключении | `inSpan` (`:141`): `startActiveSpan` и `finally { span.end() }`. Что значит исключение — сбой или ход дел, — решает `judge` |
| вложенный `with` — дочерний спан | `AsyncLocalStorageContextManager` (`:84`): контекст едет через `await` сам, номер родителя руками не передаём |
| `kind=trace.SpanKind.CLIENT` — мы клиент чужого API | `sepia.step.submit`, `.reconcile`, `.stop`, `.input` (при загрузке) — `CLIENT` с `server.address` и `server.port` ComfyUI (`comfyPeer`, `execute.ts:489`) |
| `provider.shutdown()` — дослать перед выходом | `shutdown` (`:105`): дослать, но не дольше 5 с, и снять глобальные провайдеры. Зовут `worker-main.ts`, `gate-main.ts` и обработчик `SIGTERM` в `main.ts:17` |
| п. 2: `traceparent`, W3C Trace Context | `W3CTraceContextPropagator` (`:85`). `POST /runs` читает заголовок зовущего (`app.ts:499`), `traceCarrier()` (`:161`) кладёт контекст в `run.queued` (`runs.ts:106`) |
| «для очередей контекст кладут в заголовки сообщения» | заголовок — `payload.traceparent` события `run.queued`; воркер читает его (`createdBy`, `execute.ts:196`) и делает ссылку (`linkTo`, `telemetry.ts:168`) |
| п. 4: Collector, `receivers` / `processors` / `exporters`, `service.pipelines` | `ops/otel/collector.yaml`: `otlp` по HTTP на `0.0.0.0:4318` → `batch` → `debug`; `otlp_grpc/jaeger` описан, но не включён |
| «Руками», п. 1: `docker run --rm --name otel -p 127.0.0.1:4318:4318 -v …` | сервис `otel` в `docker-compose.yml` с профилем `obs`, порт только на `127.0.0.1` |
| п. 6: семантические конвенции | `http.request.method`, `http.route`, `http.response.status_code` у `POST /runs`; `error.type`; `server.address`/`server.port`; `hw.gpu.memory.usage`/`.limit` у памяти карты. Своё — с префиксом `sepia.` |
| п. 7: текст — только осознанно, PII | текста ошибок и имён файлов в спанах нет (`inSpan`, `telemetry.ts:138`): имена бывают с названиями клиентов. Вид сбоя — в `error.type`, текст — в журнале по `sepia.run.id` и `sepia.step.seq` |
| п. 8: латентность процентилями, ошибки, насыщение | гистограмма `sepia.step.gpu.duration` (по ней считаются p50/p95), счётчик `sepia.step.failures`, память карты и очередь ComfyUI — насыщение (`server/src/metrics.ts`) |
| `gen_ai.usage.input_tokens` — из чего получается цена | `sepia.credits.spent` — кредиты, 1 кредит = 1 секунда карты |

Отличие от урока: GenAI-конвенции здесь не подходят (ниже, «Чего нет нарочно»). И корень прогона — не дочерний
спан запроса, а ссылка на него (теория выше).

## 3. Что сделано и как

### Файлы

| Файл | Что изменилось |
|---|---|
| `server/src/telemetry.ts` | новый: `startTelemetry` — включить SDK по переменной; `inSpan` — спан с судьёй «ошибка или событие»; `markError`; `traceCarrier` и `linkTo` — контекст в событие и ссылка из него. Датчикам — временность DELTA, сбой отправки — строка в лог раз в 5 минут |
| `server/src/metrics.ts` | новый: все имена метрик. `recordStep` — метрики шага у воркера; `observeGate` — датчики gate |
| `server/src/execute.ts` | корень `sepia.run`, спан на шаг, спаны фаз; `verdictOf` и `runVerdict` — что сбой, а что ход дел; итог шага в спан и в метрики — в `mustWrite`, единственном месте записи итога |
| `server/src/runs.ts` | `createRun` — спан `sepia.run.create` (PRODUCER), `traceparent` в `run.queued` |
| `server/src/app.ts` | `POST /runs` — спан `POST /runs` (SERVER) по конвенциям HTTP и спан оценки `sepia.run.quote` |
| `server/src/lease.ts` | `SETTLED` экспортируется: `mustWrite` по нему отличает запись итога от промежуточной |
| `server/src/main.ts`, `worker-main.ts`, `gate-main.ts` | включение по переменной, выключение перед выходом; gate отдаёт снимок оборота в `observeGate` |
| `server/test/telemetry.test.ts` | новый: 6 тестов на экспортёрах в памяти и подставном коллекторе |
| `ops/otel/collector.yaml` | новый: Collector OTLP/HTTP → `batch` → `debug`; Jaeger описан, не включён |
| `docker-compose.yml` | сервис `otel` (профиль `obs`) и `jaeger` (профиль `jaeger`, образ не скачан). `db` не тронут |
| `package.json` | `npm run obs:up`, `npm run obs:down` — Collector отдельно от базы. `npm run db:down` гасит и профили `obs`, `jaeger`: без этого `docker compose down` оставлял бы Collector и не мог убрать сеть (проверено) |
| `server/package.json` | восемь пакетов OpenTelemetry, версии закреплены (причины — `architecture.md`) |
| `shared/types.ts` | комментарий у `run.queued`: в `payload` может быть `traceparent` |

### Дерево прогона

Так выглядит один прогон апскейла в логе Collector. Сверху — трасса сервера, снизу — трасса захвата у воркера,
между ними ссылка.

```
POST /runs                       SERVER    http.request.method, http.route, http.response.status_code     sepia-server
├─ sepia.run.quote                         sepia.quote.credits, sepia.quote.basis
└─ sepia.run.create              PRODUCER  sepia.run.id, sepia.run.steps, sepia.run.status
        ┆  traceparent → run.queued.payload
        ┆  ссылка sepia.link = created
sepia.run                        CONSUMER  sepia.run.id, sepia.run.attempt, sepia.pipeline.id,                 sepia-worker
│                                          sepia.run.steps, sepia.run.resumed_steps, sepia.run.outcome
├─ sepia.run.plan                          sepia.plan.est_seconds, sepia.plan.from_history
├─ sepia.run.approval
└─ sepia.step  (по одному на шаг)          sepia.step.seq, sepia.step.est_seconds, sepia.step.status,
   │                                       sepia.step.gpu_seconds, sepia.credits.charged [, error.type]
   ├─ sepia.step.reserve                   sepia.credits.reserved, sepia.reserve.result (ok | over | lost)
   ├─ sepia.step.input       CLIENT¹       sepia.input.param, sepia.input.via (link | upload), sepia.input.bytes
   ├─ sepia.step.reconcile   CLIENT        если номер задачи уже был: sepia.comfy.state; событие sepia.step.resubmit
   ├─ sepia.step.submit      CLIENT        sepia.comfy.prompt_id, sepia.comfy.submission, server.address, server.port
   ├─ sepia.step.wait                      sepia.comfy.prompt_id, sepia.step.limit_seconds, sepia.step.gpu_seconds
   ├─ sepia.step.stop        CLIENT        при «Стоп» и по сроку: sepia.stop.reason; событие sepia.stop.sent
   ├─ sepia.step.collect                   sepia.output.bytes, sepia.output.reused
   └─ sepia.step.settle                    sepia.step.status, sepia.credits.charged
```

¹ `CLIENT` — только при загрузке по HTTP. Ссылкой в `input` ComfyUI (`COMFY_INPUT_DIR`) — `INTERNAL`: в чужой API
никто не ходит.

`sepia.step.settle` — расчёт по факту из шага 5: статус и списание одной транзакцией. Он всегда прямо под спаном
шага, откуда бы его ни позвали. Итог шага (статус, секунды карты, кредиты, вид сбоя) пишется в спан шага и в метрики
только после того, как фенсированная запись прошла. Не прошла — аренды нет, итог не наш, и его не считаем.

### Метрики

| Имя | Вид | Единица | Метки | Кто пишет |
|---|---|---|---|---|
| `sepia.step.gpu.duration` | гистограмма, корзины 1 с … 1 ч | `s` | `sepia.pipeline.id`, `sepia.step.status` | воркер, по каждому шагу с итогом `succeeded`, `failed` или `cancelled` |
| `sepia.step.failures` | счётчик | `{step}` | `sepia.pipeline.id`, `error.type` (вид сбоя, с `outcome_unknown`) | воркер |
| `sepia.credits.spent` | счётчик | `{credit}` | `sepia.pipeline.id` | воркер: столько же, сколько списано |
| `hw.gpu.memory.usage` | датчик | `By` | `hw.id` | gate, пока ComfyUI отвечает |
| `hw.gpu.memory.limit` | датчик | `By` | `hw.id` | gate, пока ComfyUI отвечает |
| `sepia.comfy.queue.size` | датчик | `{job}` | `sepia.job.state` (`running` / `pending`), `sepia.job.source` (`sepia` / `foreign`) | gate, пока ComfyUI отвечает |
| `sepia.executor.status` | датчик, 1 — текущее состояние | `1` | `sepia.executor.state` (`ready`, `starting`, `sleeping`, `held`, `external`, `failed`) | gate, всегда |

Секунды карты — по отметкам самого ComfyUI, без ожидания в его очереди, как и кредиты (шаг 5). Шаг, чей файл
подобран после перезапуска ComfyUI, в гистограмму не идёт: его секунды неизвестны, а ноль испортил бы процентили.

У gate все приборы — датчики (gauge), хотя память в конвенциях оборудования — UpDownCounter. Это нарочно. Датчик
отдаёт только то, что увидели в этот раз. Когда ComfyUI уснул, ряд памяти пропадает, а не тянет последнее число.
При накопительной временности SDK повторял бы старое значение. Это поймал тест до того, как переделал на датчики.

### Как связаны сервер и воркер

1. `POST /runs` открывает спан `POST /runs`. Прислал зовущий `traceparent` — спан продолжает его трассу.
2. Внутри — `sepia.run.create` (PRODUCER). В его транзакции пишется событие
   `run.queued { steps, traceparent: "00-<trace>-<span создания>-01" }`.
3. Воркер взял прогон. Если телеметрия включена, он читает `run.queued` и открывает корень `sepia.run` (CONSUMER)
   со ссылкой на этот контекст и атрибутом ссылки `sepia.link = created`.
4. Без телеметрии на сервере `traceparent` в событие не пишется (`{ steps }`, как раньше). Без неё на воркере в
   базу за ним не ходят.

Тест проверяет это побайтно: `traceparent` в событии равен `00-<trace зовущего>-<span создания>-01`, а ссылка
корня указывает на тот же спан.

### Чего нет нарочно

- **GenAI-конвенций и Langfuse.** `gen_ai.*` описывают вызов модели с токенами и промптом: `chat claude-…`,
  `gen_ai.usage.input_tokens`, `gen_ai.prompt.version`. У sepia ни токенов, ни промпта. ESRGAN — свёрточная сеть,
  у неё есть файл и секунды карты. Граф ComfyUI — не вызов API модели, а задача в чужой очереди. Натягивать
  `gen_ai.operation.name = chat` на апскейл значило бы врать хранилищу. Langfuse — платформа для LLM-трасс и
  оценок промптов, а смотреть в ней здесь нечего. Если в sepia появится шаг с моделью-текстом (подпись
  картинки, инструкция `style-edit`), тогда — `gen_ai.*` на этом шаге.
- **Автоинструментирования HTTP и базы.** Это ещё четыре-пять пакетов и спан на каждый `SELECT`. Время прогона
  уходит в карту, а не в базу. Спан сервера — только у `POST /runs`: остальное — чтение, его время не интересно.
- **`traceparent` в ComfyUI.** ComfyUI его не читает: трасса кончается на нашем спане `CLIENT`.
- **Метрик сервера** (запросы, латентность API). Сервер — тонкий слой над базой, узкое место в карте.
- **`recordException` и текста ошибки в спане.** Текст бывает с именем файла клиента (урок, п. 7). Вид сбоя — в
  `error.type`, текст — в журнале шага.
- **Метрик прогона** (доля выполненных, время до итога). Они уже считаются из базы в журнале шага 6 и
  разошлись бы со второй копией.

### Честные границы

- **Каждый захват — своя трасса, и их бывает много.** На первой живой попытке подставной ComfyUI рвал соединение
  (ошибка в моей прослойке, ниже). Воркер 56 раз взял прогон и отпустил с «ComfyUI не отвечает». В Collector
  пришло 56 коротких трасс, все со ссылкой на одно создание, ни одна не красная. Так и задумано, но в Jaeger
  прогон с мигающим ComfyUI — это пачка трасс, а не одна.
- **Память карты — со слов ComfyUI.** `/system_stats`, устройство 0: занято всеми процессами, не только ComfyUI.
  ComfyUI спит — памяти в метриках нет, хотя карта есть. `nvidia-smi` не спрашиваем.
- **Датчики — снимок раз в интервал.** Gate смотрит раз в 3 с, метрики уходят раз в минуту
  (`OTEL_METRIC_EXPORT_INTERVAL`). Пик памяти внутри минуты не виден.
- **Счётчики живут с процессом.** Перезапуск воркера обнуляет их. Хранилища метрик это переживают (`rate()`), а
  глазами в логе Collector — нет.
- **Коллектор лежит — телеметрия теряется.** Пачки копятся в очереди SDK и выбрасываются при переполнении. В лог
  процесса — одна строка на одну беду раз в 5 минут. Перед выходом досылаем не дольше 5 с. Без этого предела
  выход воркера и gate держался бы 8 с на досылку и ещё полминуты на повторы. Поэтому с телеметрией они выходят
  сами (`process.exit(0)`), когда всё своё закрыто. Замерено с коллектором на закрытом порту: gate вышел за 5,4 с,
  воркер — за 7 мс.
- **Прогоны, созданные до включения, без ссылки.** В их `run.queued` нет `traceparent`. Трасса захвата есть,
  связи с созданием нет.
- **Тесты — на подставном ComfyUI:** в настоящий они не ходят (CLAUDE.md). На карте шаг проверен 06.12 после
  слияния — [ниже](#как-включить-на-живой-системе), «Проверено на карте».

### Проверка

`npm test` — сервер 297 тестов (было 291), фронт 260, все зелёные. `npm run typecheck` чистый.
`otelcol validate` на `ops/otel/collector.yaml` проходит (образ 0.162.0).

Тесты шага (`server/test/telemetry.test.ts`):

| Тест | Что закрепляет |
|---|---|
| без переменной телеметрии нет | `startTelemetry` даёт `null` без адреса, с пустым адресом и с `OTEL_SDK_DISABLED=true`; спаны не пишутся; в `run.queued` ровно `{ steps: 1 }`; прогон идёт как раньше; подставной коллектор не получил ни одного запроса |
| трасса прогона | `POST /runs` с `traceparent` зовущего: SERVER, та же трасса, `http.*` с 201, дети `quote` и `create`; `traceparent` в событии — спан создания; корень `sepia.run` — CONSUMER без родителя, ссылка на создание, атрибуты прогона, исход `done`; дети — plan, approval, step; фазы шага по порядку: reserve, input, submit, wait, collect, settle; submit — CLIENT с номером задачи и адресом; гистограмма 1 шаг / 2,5 с, кредиты 3 — как в базе |
| упавший шаг | нехватка памяти: спан шага и `wait` — ERROR, `error.type = out_of_memory`, 4,2 с, списано 5, слова «Allocation» в спанах нет; 413: `input_too_large`, фазы reserve, input, settle; корни — `step_failed`, исход `failed`; счётчик сбоев по обоим видам |
| «Стоп», нет ComfyUI, ждёт согласия | ни одного красного спана; исходы `cancelled`, `waiting_comfy`, `waiting_approval` и их события; бронь — `over` |
| метрики gate | память в байтах, очередь по состоянию и хозяину, одно состояние исполнителя — 1; ComfyUI молчит — ни памяти, ни очереди, состояние есть |
| с переменной уходит по OTLP | настоящий OTLP/HTTP в подставной коллектор: `/v1/traces` со спаном и `service.name`, `/v1/metrics` со счётчиком; после выключения SDK снят |

**Живая проверка (05.12).** Collector из `ops/otel/collector.yaml` — `docker run --rm` на `127.0.0.1:4318`. Свои
сервер (порт 18801), воркер и gate из рабочей копии, своя временная база, подставной ComfyUI с прослойкой, которая
отдаёт память карты и список задач. Gate смотрел на службу, которой нет: ничего не запускал и не гасил. Два
прогона апскейла: первый `succeeded` (6 с карты, списано 6), второй — нехватка памяти, `failed: out_of_memory`
(4,2 с, списано 5). Потом всё погашено: процессы вышли с кодом 0, база удалена, контейнер остановлен.

Из лога Collector (сокращено, `host.name` убран):

```
Resource attributes:
     -> service.name: Str(sepia-server)
Span #1
    Trace ID       : c39da2854f40da4e2853d949f5075724
    Parent ID      : 2af33fdfab849689
    ID             : fbcde3166d9b3cb7
    Name           : sepia.run.create
    Kind           : Producer
     -> sepia.run.id: Str(6124e08c-221c-47c1-8687-814d26c6ceb9)
     -> sepia.run.status: Str(queued)
Span #2
    ID             : 2af33fdfab849689
    Name           : POST /runs
    Kind           : Server
     -> http.route: Str(/runs)
     -> http.response.status_code: Int(201)

Resource attributes:
     -> service.name: Str(sepia-worker)
     -> service.instance.id: Str(obs-worker-1731598)
Span #2
    Trace ID       : b50429bb3007335fa416284216aad305
    Parent ID      : 421944d22ae92d31
    Name           : sepia.step
    Status code    : Error
    Status message : out_of_memory
     -> sepia.step.seq: Int(1)
     -> sepia.step.status: Str(failed)
     -> sepia.step.gpu_seconds: Double(4.2)
     -> sepia.credits.charged: Int(5)
     -> error.type: Str(out_of_memory)
Span #3
    ID             : 421944d22ae92d31
    Name           : sepia.run
    Kind           : Consumer
    Status code    : Error
    Status message : упало шагов: 1 из 1
     -> sepia.run.id: Str(c668159f-3abf-4f75-9b1a-9541a37613b6)
     -> sepia.run.attempt: Int(1)
     -> sepia.run.outcome: Str(failed)
     -> error.type: Str(step_failed)
Links:
SpanLink #0
     -> Trace ID: 4d6fa5f1b6fda7eddd8c944cf9e83525
     -> ID: 70323742fb1b48c9
          -> sepia.link: Str(created)

Resource attributes:
     -> service.name: Str(sepia-gate)
     -> sepia.executor: Str(obs-live-1731598)
     -> Name: hw.gpu.memory.usage        Value: 5368709120.000000      (hw.id gpu0)
     -> Name: hw.gpu.memory.limit        Value: 17179869184.000000
     -> Name: sepia.comfy.queue.size     sepia.job.state running, sepia.job.source sepia → Value: 1.000000
     -> Name: sepia.executor.status      sepia.executor.state external → Value: 1.000000

     -> service.name: Str(sepia-worker)
     -> Name: sepia.step.gpu.duration    upscale, succeeded: Count 1, Sum 6 · upscale, failed: Count 1, Sum 4.2
     -> Name: sepia.step.failures        upscale, error.type out_of_memory → Value: 1.000000
     -> Name: sepia.credits.spent        upscale → Value: 11.000000
```

У успешного прогона в событии `run.queued` лежал
`{"steps":1,"traceparent":"00-c39da2854f40da4e2853d949f5075724-fbcde3166d9b3cb7-01"}`, а ссылка его корня
`sepia.run` вела на `c39da285…/fbcde3166d9b3cb7`. Это спан `sepia.run.create` выше. Кредиты 11 = 6 + 5, как в базе.

**Найдено по дороге.** С коллектором на закрытом порту воркер и gate после `SIGTERM` не выходили ещё около 30 с:
экспортёр OTLP повторяет отправку и держит процесс живым. Отсюда предел досылки в 5 с и `process.exit(0)` с
телеметрией (границы выше).

### Как включить на живой системе

Collector и переменная для трёх служб пользователя. Перезапуск `sepia.target` перезапускает сервер, воркер и gate.
Это путь после `ops/install.sh`. На 05.12 службы не поставлены (в systemd пользователя есть только `sepia-comfy`):
сервер, воркер и gate запущены руками, и переменную тогда даёт сама команда запуска, как в README, «Запуск».
ComfyUI живёт в своей службе `sepia-comfy` и не гаснет. Идущий прогон воркер подхватит после аренды (шаг 3), так
что лучше включать, когда карта свободна.

```sh
cd ~/Desktop/Projects/sepia
npm run obs:up                                           # Collector из ops/otel/collector.yaml, 127.0.0.1:4318
systemctl --user set-environment OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
systemctl --user restart sepia.target
docker compose logs -f otel                              # спаны и метрики в логе Collector
```

В логе служб появится строка `телеметрия: sepia-worker → http://127.0.0.1:4318 (OTLP/HTTP), метрики раз в 60 с`.
`set-environment` живёт до перезахода в систему. Чтобы навсегда — переопределение каждой из трёх служб
(`systemctl --user edit sepia-worker.service` и так же `sepia.service`, `sepia-gate.service`) с двумя строками:

```ini
[Service]
Environment=OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

Выключить:

```sh
systemctl --user unset-environment OTEL_EXPORTER_OTLP_ENDPOINT
systemctl --user restart sepia.target
npm run obs:down
```

Смотреть дерево в браузере. Скачать и поднять Jaeger:
`docker compose --profile jaeger up -d jaeger`. В `ops/otel/collector.yaml` в `pipelines.traces.exporters`
поставить `[debug, otlp_grpc/jaeger]`, затем `docker compose restart otel`. Дерево — на http://127.0.0.1:16686,
сервис `sepia-worker`.

Проверка на карте, руками: включить, как выше, поставить один апскейл из интерфейса и найти в логе Collector
`sepia.run` с этим `sepia.run.id`. `sepia.step.wait` должен быть почти всем временем шага, а
`sepia.step.gpu_seconds` — совпасть со списанным в карточке прогона.

**Проверено на карте** (06.12, 00:14, после слияния). Collector — `docker compose --profile obs up -d --pull never otel`.
Gate, сервер и воркер перезапущены с `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` и
`OTEL_METRIC_EXPORT_INTERVAL=10000`. Один апскейл RTX VSR поставлен через MCP (`npm run -s mcp:check … --start`), прогон
`460f1f8e`. Дерево из лога Collector:

```
POST /api/runs        sepia-server  SERVER    76 мс  http.response.status_code=201
├─ sepia.run.quote                             1 мс  sepia.quote.credits=1, basis=manifest
└─ sepia.run.create                 PRODUCER  74 мс  ID a6cd02687198b1c9, trace 1cdb0e79…
sepia.run              sepia-worker  CONSUMER 1632 мс  outcome=done, attempt=1; link → 1cdb0e79…/a6cd02687198b1c9 (created)
├─ sepia.run.plan                              7 мс  est_seconds=1, from_history=false
├─ sepia.run.approval                          2 мс
└─ sepia.step                                1620 мс  status=succeeded, gpu_seconds=1.1, credits.charged=2
   ├─ sepia.step.reserve                       1 мс  reserved=1, result=ok
   ├─ sepia.step.input                         1 мс  via=link
   ├─ sepia.step.submit            CLIENT     25 мс  server.address=127.0.0.1, server.port=8188
   ├─ sepia.step.wait                       1547 мс  gpu_seconds=1.1, limit_seconds=21600
   ├─ sepia.step.collect                      36 мс  output.bytes=10255522
   └─ sepia.step.settle                        7 мс  status=succeeded, credits.charged=2
```

`sepia.step.wait` — 95% времени шага, как и ждали. Секунды карты в спане (1,1) и в гистограмме
`sepia.step.gpu.duration` (count 1, sum 1,093) совпали с карточкой прогона. `sepia.credits.spent` = 2 = `spentCredits`
прогона: шаг списывается вверх до целой секунды. Gate: `hw.gpu.memory.usage` 1 271 922 688 из
`hw.gpu.memory.limit` 16 593 715 200 (`hw.id` gpu0). Потом всё вернул: три процесса без `OTEL_*`, `npm run obs:down`.
Gate с работающим Collector вышел по SIGTERM за 0,25 с.

### Как это объяснить

«Каждый захват прогона — трасса OpenTelemetry: корень, по спану на шаг, в шаге фазы — бронь, загрузка, отправка,
ожидание карты, сбор, расчёт. Прогон живёт в очереди часами и берётся несколько раз, поэтому захват не дочерний
спан запроса, а отдельная трасса со span link на спан создания. Контекст кладу в событие постановки как
`traceparent` — это заголовок сообщения очереди, только очередь — таблица. Упавший шаг — ERROR с `error.type` из
закрытого списка сбоев. "Стоп", "нет карты", "ждёт согласия" — события, а не ошибки, иначе красное перестаёт
что-то значить. Метрики — гистограмма секунд карты, счётчики сбоев и кредитов, память и очередь карты; метки только
с малым числом значений, номера прогона в них нет. Включается одной стандартной переменной; без неё SDK даже не
грузится, а код работает с пустым API. GenAI-конвенции я сознательно не взял: апскейл — не вызов LLM, токенов нет».

## Дальше

Шаг 7 — MCP-сервер: агент ставит задачу, узнаёт цену, ждёт, останавливает. Шаг 9 — тот же прогон на DBOS и на
Temporal.
