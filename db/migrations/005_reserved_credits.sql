-- Шаг 5: бронь кредитов перед шагом. Сколько секунд карты забронировано под шаг и ещё не пересчитано по факту.
-- Лежит в строке шага, а не в памяти воркера: после его смерти следующий не бронирует второй раз и возвращает
-- разницу между бронью и фактом. Проверка до ALTER: см. 001.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'steps' AND column_name = 'reserved_credits') THEN
    ALTER TABLE steps ADD COLUMN reserved_credits integer NOT NULL DEFAULT 0;
  END IF;
END $$;
