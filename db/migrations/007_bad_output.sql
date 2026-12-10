-- Шаг 13в: проверка выхода. Новый вид сбоя `bad_output` — ComfyUI сказал «готово», файл есть, но не тот (пустой, битый,
-- чёрный, не того размера, короче входа, растянутая копия входа) — и счётчик повторов шага по нему.
-- Повторяемо: миграции применяются при каждом старте, каждая часть проверяет, сделана ли она (ALTER — только когда нужно).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'steps' AND column_name = 'output_retries') THEN
    -- Сколько раз шаг считался заново с новым сидом, потому что выход не прошёл проверку. Не больше одного (execute.ts).
    ALTER TABLE steps ADD COLUMN output_retries integer NOT NULL DEFAULT 0;
  END IF;

  -- Закрытый список тот же, что FAILURES в shared/types.ts: ограничение пересоздаётся, только если в нём нет нового слова.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'steps'::regclass AND conname = 'steps_failure_check' AND pg_get_constraintdef(oid) LIKE '%bad_output%') THEN
    ALTER TABLE steps DROP CONSTRAINT IF EXISTS steps_failure_check;
    ALTER TABLE steps ADD CONSTRAINT steps_failure_check CHECK (failure IN (
      'input_too_large', 'input_changed', 'graph_rejected', 'out_of_memory', 'execution_error', 'interrupted',
      'deadline', 'no_result', 'bad_output', 'provider_error', 'outcome_unknown', 'internal'));
  END IF;
END $$;
