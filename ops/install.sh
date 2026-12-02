#!/usr/bin/env bash
# Поставить sepia службой пользователя: зависимости, сборка интерфейса, unit, автозапуск.
# --dry-run — напечатать все шаги и ничего не делать.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"
PORT="${PORT:-8801}"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

# Служба пользователя нужна именно пользовательская: от root её не ставим.
if [ "$(id -u)" -eq 0 ]; then
  echo "install.sh: не запускай от root — это служба пользователя" >&2
  exit 1
fi

step() { # печатает шаг и, если не --dry-run, выполняет его
  echo "+ $*"
  [ "$DRY" -eq 1 ] || "$@"
}

cd "$REPO"
step npm ci
step npm run build -w web

COMFY_DIR="${COMFY_DIR:-$HOME/Desktop/ComfyUI}" # где лежит ComfyUI с venv: подставляется в службу sepia-comfy

for unit in sepia.service sepia-worker.service sepia-gate.service; do
  echo "+ sed 's|@REPO@|$REPO|g' ops/$unit > $UNIT_DIR/$unit"
  if [ "$DRY" -eq 0 ]; then
    mkdir -p "$UNIT_DIR"
    sed "s|@REPO@|$REPO|g" "ops/$unit" > "$UNIT_DIR/$unit"
  fi
done
# Служба ComfyUI: без [Install] — её запускает gate, в автозапуск она не попадает.
echo "+ sed 's|@REPO@|$REPO|g; s|@COMFY@|$COMFY_DIR|g' ops/sepia-comfy.service > $UNIT_DIR/sepia-comfy.service"
if [ "$DRY" -eq 0 ]; then
  mkdir -p "$UNIT_DIR"
  sed "s|@REPO@|$REPO|g; s|@COMFY@|$COMFY_DIR|g" ops/sepia-comfy.service > "$UNIT_DIR/sepia-comfy.service"
fi
[ -x "$COMFY_DIR/venv/bin/python" ] || echo "! в $COMFY_DIR нет venv/bin/python — sepia-comfy не запустится (COMFY_DIR=… ops/install.sh)"
echo "+ cp ops/sepia.target $UNIT_DIR/sepia.target"
if [ "$DRY" -eq 0 ]; then
  mkdir -p "$UNIT_DIR"
  cp ops/sepia.target "$UNIT_DIR/sepia.target"
fi

step systemctl --user daemon-reload
step systemctl --user enable --now sepia.target
# sepia.target уже стоит и «живёт»: gate, добавленный позже, сам не стартует — запускаем его явно.
step systemctl --user restart sepia-gate.service

echo "Готово. Открыть: http://127.0.0.1:$PORT (с телефона — http://$(hostname):$PORT через тейлнет)"
[ "$DRY" -eq 1 ] && echo "(это был --dry-run: ничего не сделано)"
exit 0
