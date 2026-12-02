-- Отметка «лучший» у шага и «убрать из ленты» у прогона.
-- Миграции применяются при каждом старте сервера, воркера и gate, без таблицы «что уже применено», а свежая база
-- (где колонки уже есть в schema.sql) не должна на них падать. ADD COLUMN IF NOT EXISTS берёт ACCESS EXCLUSIVE даже
-- когда колонка есть, и две службы со стартом в разном порядке блокировок (steps → runs против runs → steps) могут
-- встать в deadlock; поэтому сначала смотрим в information_schema (без блокировки), а ALTER — только если колонки нет.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'steps' AND column_name = 'starred') THEN
    ALTER TABLE steps ADD COLUMN starred boolean NOT NULL DEFAULT false;
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs' AND column_name = 'hidden') THEN
    ALTER TABLE runs ADD COLUMN hidden boolean NOT NULL DEFAULT false;
  END IF;
END $$;
