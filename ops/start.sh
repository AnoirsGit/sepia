#!/usr/bin/env bash
# Запуск sepia: база в Docker и сервер. Сам ничего не собирает.
# Слушает 127.0.0.1 и, если тейлнет включён, адрес этого компьютера в нём — больше нигде.
# --print — только показать, что было бы запущено.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8801}"

# Адрес в тейлнете: команды может не быть, а тейлнет — не работать. Тогда слушаем только локально.
HOST="127.0.0.1"
if command -v tailscale >/dev/null 2>&1; then
  if ip="$(tailscale ip -4 2>/dev/null | head -n1)" && [ -n "$ip" ]; then
    HOST="127.0.0.1,$ip"
  else
    echo "start.sh: тейлнет не ответил, слушаю только 127.0.0.1" >&2
  fi
fi

if [ "${1:-}" = "--print" ]; then
  echo "cd $REPO"
  echo "docker compose up -d db"
  echo "HOST=$HOST PORT=$PORT exec node server/src/main.ts"
  exit 0
fi

cd "$REPO"
docker compose up -d db
HOST="$HOST" PORT="$PORT" exec node server/src/main.ts
