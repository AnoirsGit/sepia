-- Прогон: одна задача пользователя, например «собери ролик из восьми кадров»
CREATE TABLE runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL,                  -- чей прогон: организация (арендатор)
  user_id          uuid NOT NULL,                  -- кто запустил
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'waiting_approval', 'cancelling',
                                     'succeeded', 'failed', 'cancelled')),
  input            jsonb NOT NULL,                 -- что просили
  budget_credits   integer NOT NULL DEFAULT 0,     -- сколько кредитов человек одобрил
  spent_credits    integer NOT NULL DEFAULT 0,     -- сколько уже списано
  attempt          integer NOT NULL DEFAULT 0,     -- сколько раз прогон брали в работу
  lease_owner      text,                           -- какой воркер ведёт прогон
  lease_until      timestamptz,                    -- до какого времени его аренда жива
  cancel_requested boolean NOT NULL DEFAULT false, -- человек нажал «стоп»
  error            text,
  hidden           boolean NOT NULL DEFAULT false, -- убран из ленты и списков (миграция 001); файлы на диске остаются
  preset_version   text,                           -- версия входа: sha256 пресета, графа и привязки параметров (миграция 007)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX runs_claim_idx ON runs (created_at) WHERE status IN ('queued', 'running', 'cancelling');

-- Шаг: одно действие прогона. Журнал шагов и есть чекпоинт
CREATE TABLE steps (
  run_id           uuid NOT NULL REFERENCES runs (id),
  seq              integer NOT NULL,               -- порядковый номер шага в прогоне
  kind             text NOT NULL,                  -- plan | quote | approve | generate | assemble
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'submitting', 'submitted', 'succeeded', 'failed', 'cancelled', 'unknown')),
  idempotency_key  text NOT NULL UNIQUE,           -- один ключ на все повторы этого шага
  provider_job_id  text,                           -- номер задачи у провайдера, когда он известен
  result           jsonb,
  error            text,
  starred          boolean NOT NULL DEFAULT false, -- владелец отметил результат как лучший (миграция 001)
  submissions      integer NOT NULL DEFAULT 0,     -- сколько раз шаг отправляли в ComfyUI; из него и ключа — prompt_id (миграция 002)
  reserved_credits integer NOT NULL DEFAULT 0,     -- бронь под шаг, ещё не пересчитанная по факту (миграция 005)
  failure          text,                            -- вид сбоя из закрытого списка у failed и unknown (миграция 006)
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);

-- Событие: журнал, в который только дописывают. Из него читают прогресс и разбирают сбои
CREATE TABLE events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id           uuid NOT NULL REFERENCES runs (id),
  type             text NOT NULL,                  -- run.started, step.submitted, step.succeeded, run.cancelled …
  payload          jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_run_idx ON events (run_id, id);
