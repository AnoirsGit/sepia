-- Шаг 1д: избранные папки и статус шага «пропущен» (имя занято, save.onTaken = skip).
-- Повторяемо: миграции применяются при каждом старте.
CREATE TABLE IF NOT EXISTS places (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  root       text NOT NULL,
  path       text NOT NULL,
  label      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (root, path)
);

-- Ограничение пересоздаётся один раз: если «skipped» в нём уже есть, ничего не трогаем (не берём блокировку при каждом старте).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'steps'::regclass AND conname = 'steps_status_check' AND pg_get_constraintdef(oid) LIKE '%skipped%'
  ) THEN
    ALTER TABLE steps DROP CONSTRAINT IF EXISTS steps_status_check;
    ALTER TABLE steps ADD CONSTRAINT steps_status_check
      CHECK (status IN ('pending', 'submitting', 'submitted', 'succeeded', 'failed', 'cancelled', 'unknown', 'skipped'));
  END IF;
END $$;
