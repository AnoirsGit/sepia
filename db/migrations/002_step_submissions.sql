-- Сколько раз шаг отправляли в ComfyUI (шаг 2). Номер задачи (prompt_id) считается из ключа шага и этого числа,
-- поэтому после смерти воркера следующий считает тот же номер и спрашивает ComfyUI о нём, а не шлёт вслепую.
-- Растёт только когда доказано, что прошлая отправка результата не оставила. Проверка до ALTER: см. 001.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'steps' AND column_name = 'submissions') THEN
    ALTER TABLE steps ADD COLUMN submissions integer NOT NULL DEFAULT 0;
  END IF;
END $$;
