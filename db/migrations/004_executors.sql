-- Исполнитель (шаг 3, миграция 004): одна строка на машину, где стоит карта. Её пишет sepia-gate, читают сервер и воркер.
-- state — одно из семи слов; desired и hold_until пишет сервер (кнопки «Запустить» и «Играю до …»), это и есть
-- канал «сервер → ПК». queue — последний снимок /api/jobs ComfyUI с пометкой «наша / чужая». IF NOT EXISTS: см. 001.
CREATE TABLE IF NOT EXISTS executors (
  name          text PRIMARY KEY,
  state         text NOT NULL DEFAULT 'offline'
                CHECK (state IN ('ready', 'starting', 'sleeping', 'held', 'external', 'failed', 'offline')),
  reason        text NOT NULL DEFAULT '',
  since         timestamptz NOT NULL DEFAULT now(),
  comfy_owned   boolean NOT NULL DEFAULT false,
  vram_used_mb  integer,
  vram_total_mb integer,
  desired       text NOT NULL DEFAULT 'auto' CHECK (desired IN ('up', 'auto', 'hold')),
  desired_at    timestamptz,
  hold_until    timestamptz,
  heartbeat     timestamptz,
  queue         jsonb NOT NULL DEFAULT '[]',
  queue_at      timestamptz
);
