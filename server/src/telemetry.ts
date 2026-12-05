// Шаг 8. Наблюдаемость: трассы и метрики по OpenTelemetry (урок roadmap-devops/07, docs/steps/08-observability.md).
//
// Включается одной стандартной переменной — OTEL_EXPORTER_OTLP_ENDPOINT, адрес коллектора без `/v1/traces`
// (например http://127.0.0.1:4318). Нет переменной — SDK даже не загружается: ни соединения, ни строки в логе.
// Код sepia при этом зовёт спаны и счётчики всегда — через API OpenTelemetry, у которого без SDK всё пустое: спан не
// пишется, счётчик ничего не считает. Поэтому «выключено» — не `if` в каждом месте, а пустая реализация того же API.
//
// Что включается (урок, «Код 1»):
//  - ресурс — общие атрибуты процесса: service.name (sepia-server, sepia-worker, sepia-gate), host.name;
//  - трассы: TracerProvider → BatchSpanProcessor (пачки) → OTLP/HTTP, `/v1/traces`;
//  - метрики: MeterProvider → PeriodicExportingMetricReader → OTLP/HTTP, `/v1/metrics`, раз в OTEL_METRIC_EXPORT_INTERVAL мс;
//  - контекст: AsyncLocalStorage — дочерний спан сам находит родителя через `await`, номер спана руками не передаём;
//  - распространение: W3C Trace Context — `traceparent` (урок, п. 2).
import { hostname } from 'node:os'
import { context, diag, DiagLogLevel, isSpanContextValid, metrics, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import type { Attributes, Context, Link, Span } from '@opentelemetry/api'
import type { SpanExporter } from '@opentelemetry/sdk-trace'
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics'

export type Service = 'sepia-server' | 'sepia-worker' | 'sepia-gate'

export interface Telemetry {
  /** Дослать всё накопленное сейчас (тесты читают подставной экспортёр после этого). */
  flush(): Promise<void>
  /** Дослать и выключить перед выходом процесса. Глобальные провайдеры снимаются — тест может включить заново. */
  shutdown(): Promise<void>
}

/** Подставные экспортёры для тестов: спаны и метрики остаются в памяти, сети нет. */
export interface TestExporters { spans: SpanExporter; metrics: PushMetricExporter }

type Env = Record<string, string | undefined>

let on = false
/** Включена ли телеметрия в этом процессе. Нужно там, где без неё лишней была бы сама работа (запрос в базу за ссылкой). */
export const telemetryOn = (): boolean => on

/** Хочет ли окружение телеметрию: есть адрес коллектора и нет стандартного выключателя OTEL_SDK_DISABLED=true. */
export function telemetryWanted(env: Env): boolean {
  if ((env.OTEL_SDK_DISABLED ?? '').trim().toLowerCase() === 'true') return false
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim())
}

/**
 * Включить телеметрию процесса. null — окружение её не просит, и ничего не зарегистрировано.
 * `instance` — имя этого экземпляра (у воркера — его имя в аренде), `attributes` — свои атрибуты ресурса.
 * Адрес, заголовки и сроки отправки экспортёр OTLP читает из стандартных переменных OTEL_EXPORTER_OTLP_* сам.
 */
export async function startTelemetry(service: Service, opts: { env?: Env; instance?: string; attributes?: Attributes; exporters?: TestExporters } = {}): Promise<Telemetry | null> {
  const env = opts.env ?? process.env
  if (!opts.exporters && !telemetryWanted(env)) return null
  if (on) throw new Error('телеметрия в этом процессе уже включена')
  // SDK грузится только здесь: без переменной его модулей нет даже в памяти процесса.
  const [{ TracerProvider, BatchSpanProcessor }, sdkMetrics, { defaultResource, resourceFromAttributes }, { W3CTraceContextPropagator }, { AsyncLocalStorageContextManager }] = await Promise.all([
    import('@opentelemetry/sdk-trace'), import('@opentelemetry/sdk-metrics'), import('@opentelemetry/resources'),
    import('@opentelemetry/core'), import('@opentelemetry/context-async-hooks'),
  ])
  const { MeterProvider, PeriodicExportingMetricReader, AggregationTemporality, InstrumentType } = sdkMetrics
  const spans = opts.exporters?.spans ?? new (await import('@opentelemetry/exporter-trace-otlp-http')).OTLPTraceExporter()
  const sink = opts.exporters?.metrics ?? new (await import('@opentelemetry/exporter-metrics-otlp-http')).OTLPMetricExporter()
  // Датчик (gauge) — снимок «сейчас». При накопительной временности SDK повторяет последнее значение ряда, который в
  // этот раз не наблюдали: ComfyUI уснул, а память карты в метриках так и висела бы на последнем числе. Датчикам —
  // только увиденное в этот раз; счётчикам и гистограммам — как решит экспортёр (по умолчанию накопительно).
  const points: PushMetricExporter = {
    export: (m, done) => sink.export(m, done),
    forceFlush: () => sink.forceFlush(),
    shutdown: () => sink.shutdown(),
    selectAggregationTemporality: (t) => t === InstrumentType.OBSERVABLE_GAUGE || t === InstrumentType.GAUGE
      ? AggregationTemporality.DELTA
      : sink.selectAggregationTemporality?.(t) ?? AggregationTemporality.CUMULATIVE,
  }

  const resource = defaultResource().merge(resourceFromAttributes({
    'service.name': service, // по нему процесс ищут в Jaeger; без него — unknown_service
    'host.name': hostname(),
    ...(opts.instance ? { 'service.instance.id': opts.instance } : {}),
    ...opts.attributes,
  }))
  // Метрики — раз в минуту по умолчанию (стандарт); срок одной отправки не может быть дольше промежутка между ними.
  const every = Number(env.OTEL_METRIC_EXPORT_INTERVAL) > 0 ? Number(env.OTEL_METRIC_EXPORT_INTERVAL) : 60_000
  const tp = new TracerProvider({ resource, spanProcessors: [new BatchSpanProcessor({ exporter: spans })] })
  const mp = new MeterProvider({ resource, readers: [new PeriodicExportingMetricReader({ exporter: points, exportIntervalMillis: every, exportTimeoutMillis: Math.min(30_000, every) })] })

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(tp)
  metrics.setGlobalMeterProvider(mp)
  // Коллектор не отвечает — SDK молчал бы совсем (ошибки отправки идут в diag). Одна строка в лог на одну и ту же
  // беду раз в пять минут: видно, что телеметрия не доходит, и лог не тонет.
  if (!opts.exporters) {
    const said = new Map<string, number>()
    const say = (msg: string, ...args: unknown[]) => {
      const line = `телеметрия: ${[msg, ...args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a)))].join(' ')}`.slice(0, 300)
      const key = line.slice(0, 120)
      if (Date.now() - (said.get(key) ?? 0) < 300_000) return
      said.set(key, Date.now())
      console.warn(line)
    }
    diag.setLogger({ error: say, warn: say, info: () => {}, debug: () => {}, verbose: () => {} }, DiagLogLevel.WARN)
    console.log(`телеметрия: ${service} → ${env.OTEL_EXPORTER_OTLP_ENDPOINT} (OTLP/HTTP), метрики раз в ${Math.round(every / 1000)} с`)
  }
  on = true
  return {
    flush: async () => { await tp.forceFlush(); await mp.forceFlush() },
    shutdown: async () => {
      try {
        // Коллектор лежит — экспортёр повторяет отправку с паузами (замерено: почти 8 с). Выход воркера и gate этим не
        // держим: ждём не дольше 5 с, недосланное пропадает — это телеметрия, а не данные прогона.
        await Promise.race([Promise.allSettled([tp.shutdown(), mp.shutdown()]), new Promise((r) => setTimeout(r, 5000).unref())])
      } finally {
        trace.disable(); metrics.disable(); propagation.disable(); context.disable(); diag.disable()
        on = false
      }
    },
  }
}

/** Трейсер sepia. Берётся заново при каждом спане: закэшированный пережил бы выключение и смотрел бы в старый SDK. */
export const tracer = () => trace.getTracer('sepia')

/**
 * Чем считать брошенное. В JS исключением выражается и сбой, и обычный ход дел — «Стоп», «ждёт согласия», «нет
 * связи». Сбой — статус ERROR и `error.type`; остальное — событие на спане, без ошибки (теория шага 6: это не сбои).
 */
export type Verdict = { error: string; message?: string } | { event: string; attributes?: Attributes }

/** Без своего судьи любое исключение — ошибка; `error.type` — имя класса, как велят конвенции, когда другого нет. */
const anyError = (e: unknown): Verdict => ({ error: e instanceof Error ? e.constructor.name : 'unknown' })

/** Пометить спан ошибкой: `error.type` — слово с малым числом значений (у шага — вид сбоя из закрытого списка). */
export function markError(span: Span | undefined, errorType: string, message?: string): void {
  span?.setAttribute('error.type', errorType)
  span?.setStatus({ code: SpanStatusCode.ERROR, message: message ?? errorType })
}

/**
 * Выполнить `fn` внутри спана — дочернего для текущего (или для `parent`). Спан закрывается всегда, даже если `fn`
 * бросила; что брошено — ошибка или событие, — решает `judge`. Текста ошибок и имён файлов в спане нет нарочно:
 * они бывают с именами клиентов (урок, п. 7), а по `sepia.run.id` и `sepia.step.seq` текст находится в журнале.
 */
export function inSpan<T>(
  name: string, attributes: Attributes, fn: (span: Span) => Promise<T>,
  opts: { kind?: SpanKind; links?: Link[]; parent?: Context; judge?: (e: unknown) => Verdict } = {},
): Promise<T> {
  const judge = opts.judge ?? anyError
  return tracer().startActiveSpan(name, { attributes, kind: opts.kind ?? SpanKind.INTERNAL, links: opts.links ?? [] }, opts.parent ?? context.active(), async (span) => {
    try {
      return await fn(span)
    } catch (e) {
      const v = judge(e)
      if ('error' in v) markError(span, v.error, v.message)
      else span.addEvent(v.event, v.attributes)
      throw e
    } finally {
      span.end()
    }
  })
}

/** Контекст текущего спана для записи рядом с данными: `{ traceparent }` по W3C. Без телеметрии — пустой объект. */
export function traceCarrier(): Record<string, string> {
  const carrier: Record<string, string> = {}
  propagation.inject(context.active(), carrier)
  return carrier
}

/** Ссылка (span link) на спан, чей контекст записан в `carrier`. Контекста нет или он битый — ссылок нет. */
export function linkTo(carrier: unknown, attributes?: Attributes): Link[] {
  if (!carrier || typeof carrier !== 'object') return []
  const sc = trace.getSpanContext(propagation.extract(ROOT_CONTEXT, carrier as Record<string, string>))
  return sc && isSpanContextValid(sc) ? [{ context: sc, ...(attributes ? { attributes } : {}) }] : []
}

/** Спан `span` — родитель следующего, кто бы его ни открывал (у расчёта по факту родитель — всегда спан шага). */
export const under = (span: Span): Context => trace.setSpan(context.active(), span)
