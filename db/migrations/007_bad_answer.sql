-- Шаг 13а: новый вид сбоя `bad_answer` — ComfyUI отдал текст, но не тот, что обещает пайплайн (судья ответил не
-- строгим JSON вердикта). Список тот же, что FAILURES в shared/types.ts.
-- Повторяемо: миграции применяются при каждом старте. Слово ДОПИСЫВАЕТСЯ к тому списку, что уже стоит в ограничении,
-- а не переписывает его целиком: другая ветка, добавившая свой вид своей миграцией, не потеряет его после слияния.
DO $$
DECLARE
  def text;
  vals text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'steps'::regclass AND conname = 'steps_failure_check';
  IF def IS NOT NULL AND def NOT LIKE '%''bad_answer''%' THEN
    -- В определении слова стоят как 'input_too_large'::text — их и собираем обратно в список.
    SELECT string_agg(quote_literal(m[1]), ', ') INTO vals FROM regexp_matches(def, '''([a-z_]+)''', 'g') AS m;
    ALTER TABLE steps DROP CONSTRAINT steps_failure_check;
    EXECUTE format('ALTER TABLE steps ADD CONSTRAINT steps_failure_check CHECK (failure IN (%s, %L))', vals, 'bad_answer');
  END IF;
END $$;
