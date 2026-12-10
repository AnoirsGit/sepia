-- Шаг 13е: версия входа прогона — sha256 канонического JSON пресета, графа и привязки параметров на момент постановки
-- (у прогона без пресета — та же формула без пресета). id пресета лежит в `input` (что просили), версия — здесь (с чем
-- приняли). Воркер сверяет её перед работой: пресет поправили, пока прогон стоял, — на карту он не идёт.
-- У прогонов до шага 13е колонка пустая. Проверка до ALTER: см. 001.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs' AND column_name = 'preset_version') THEN
    ALTER TABLE runs ADD COLUMN preset_version text;
  END IF;
END $$;
