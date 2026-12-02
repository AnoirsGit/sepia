-- Отметка «лучший» у шага и «убрать из ленты» у прогона.
-- IF NOT EXISTS: миграции применяются при каждом старте сервера, без таблицы «что уже применено»,
-- и свежая база (где колонки уже есть в schema.sql) не должна на них падать. Повтор безопасен.
ALTER TABLE steps ADD COLUMN IF NOT EXISTS starred boolean NOT NULL DEFAULT false;
ALTER TABLE runs  ADD COLUMN IF NOT EXISTS hidden  boolean NOT NULL DEFAULT false;
