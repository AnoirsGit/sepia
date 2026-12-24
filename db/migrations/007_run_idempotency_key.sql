-- Шаг 9-0: ключ против повторной постановки прогона. Клиент присылает `Idempotency-Key` с `POST /runs`; ответ
-- потерялся, клиент повторил — сервер находит прогон по ключу, а не ставит второй (урок 02, п. 4).
-- `idempotency_key` — тот, что прислал клиент; `request_hash` — отпечаток тела первого запроса: тот же ключ с другим
-- телом — ошибка клиента, а не повтор. Без ключа обе колонки пустые: старые прогоны и запросы без заголовка.
-- Ключ уникален внутри арендатора (у нас он один, но так ключи двух клиентов не столкнутся, если их станет больше).
-- Уникальный индекс, а не проверка в коде: два одинаковых запроса параллельно пройдут любую проверку «нет ли уже»
-- одновременно; второй INSERT упрётся в индекс и подождёт коммита первого. Проверка до ALTER: см. 001.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs' AND column_name = 'idempotency_key') THEN
    ALTER TABLE runs ADD COLUMN idempotency_key text, ADD COLUMN request_hash text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'runs_idempotency_key_idx') THEN
    CREATE UNIQUE INDEX runs_idempotency_key_idx ON runs (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  END IF;
END $$;
