-- Шаг 6: вид сбоя шага из закрытого списка. Текст ошибки (`error`) остаётся — его читает человек; по `failure`
-- считают: сколько раз и сколько секунд карты ушло на каждый вид. Список тот же, что FAILURES в shared/types.ts.
-- Повторяемо: миграции применяются при каждом старте, каждая часть проверяет, сделана ли она.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'steps' AND column_name = 'failure') THEN
    ALTER TABLE steps ADD COLUMN failure text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'steps'::regclass AND conname = 'steps_failure_check') THEN
    ALTER TABLE steps ADD CONSTRAINT steps_failure_check CHECK (failure IN (
      'input_too_large', 'input_changed', 'graph_rejected', 'out_of_memory', 'execution_error', 'interrupted',
      'deadline', 'no_result', 'provider_error', 'outcome_unknown', 'internal'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'steps'::regclass AND conname = 'steps_failure_needed') THEN
    -- Шаги, упавшие до шага 6: вида у них нет, он выводится из текста ошибки — один раз, здесь. Правила — по тем
    -- текстам, что писал исполнитель (server/src/providers/comfy.ts, execute.ts); что не узнано — internal.
    UPDATE steps SET failure = CASE
        WHEN status = 'unknown' THEN 'outcome_unknown'
        WHEN error LIKE '%max-upload-size%' OR error LIKE 'загрузка файла: ответ 413%' THEN 'input_too_large'
        WHEN error ILIKE '%out of memory%' THEN 'out_of_memory'
        WHEN error LIKE 'граф не принят%' THEN 'graph_rejected'
        WHEN error LIKE 'срок шага вышел%' THEN 'deadline'
        WHEN error LIKE 'задачу прервали в ComfyUI%' THEN 'interrupted'
        WHEN error LIKE 'ComfyUI закончил, но файла результата нет%' THEN 'no_result'
        WHEN error LIKE 'ComfyUI:%' THEN 'execution_error'
        ELSE 'internal' END
      WHERE status IN ('failed', 'unknown') AND failure IS NULL;
    -- У каждого упавшего шага — вид, у остальных — нет: правило держит сама база.
    ALTER TABLE steps ADD CONSTRAINT steps_failure_needed CHECK ((status IN ('failed', 'unknown')) = (failure IS NOT NULL));
  END IF;
END $$;
