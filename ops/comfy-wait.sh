#!/usr/bin/env bash
# Ждёт, пока ComfyUI ответит 200 на /system_stats и порт слушает именно главный процесс нашей службы. Зовётся из
# ExecStartPost службы sepia-comfy: пока он не вернулся, служба «activating», а `systemctl start` держится.
# Не дождались — выход 1, служба считается не поднявшейся.
# Порт — COMFY_PORT (из ~/.config/sepia/comfy.env), срок — COMFY_START_TIMEOUT секунд (по умолчанию 240),
# главный PID — первый аргумент (в юните — $MAINPID): без этой проверки 200 мог бы отдать ComfyUI, запущенный руками,
# а наш Python при этом упал бы с «address already in use» — и служба считалась бы поднявшейся.
set -u
port="${COMFY_PORT:-8188}"
mainpid="${1:-${MAINPID:-}}"
deadline=$(( $(date +%s) + ${COMFY_START_TIMEOUT:-240} ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:${port}/system_stats" || true)"
  if [ "$code" = "200" ]; then
    if [ -z "$mainpid" ]; then
      echo "comfy-wait: не передан MAINPID — не могу проверить, что порт ${port} слушает наша служба" >&2
      exit 1
    fi
    # Слушатель порта: ss показывает pid=N. Чужой процесс или ничего — не наш ComfyUI, ждём дальше (до срока).
    if ss -H -ltnp "sport = :${port}" 2>/dev/null | grep -q "pid=${mainpid},"; then exit 0; fi
  fi
  sleep 1
done
echo "comfy-wait: порт ${port} не слушает главный процесс службы (MAINPID=${mainpid:-?}) или ComfyUI не ответил за ${COMFY_START_TIMEOUT:-240} с" >&2
exit 1
