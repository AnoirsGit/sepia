#!/usr/bin/env bash
# Ждёт, пока ComfyUI ответит 200 на /system_stats. Зовётся из ExecStartPost службы sepia-comfy: пока он не вернулся,
# служба «activating», а `systemctl start` держится. Не дождались — выход 1, служба считается не поднявшейся.
# Порт — COMFY_PORT (из ~/.config/sepia/comfy.env), срок — COMFY_START_TIMEOUT секунд (по умолчанию 240).
set -u
port="${COMFY_PORT:-8188}"
deadline=$(( $(date +%s) + ${COMFY_START_TIMEOUT:-240} ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:${port}/system_stats" || true)"
  [ "$code" = "200" ] && exit 0
  sleep 1
done
echo "comfy-wait: ComfyUI не ответил на порту ${port} за ${COMFY_START_TIMEOUT:-240} с" >&2
exit 1
