#!/usr/bin/env bash
# virtual.sh команда… — выполнить программу на виртуальном экране kwin; на мониторе ничего не появляется. Код — код программы.
# KWin живёт на своей шине D-Bus: иначе спорил бы с рабочим столом за имя org.kde.KWin. Сама программа получает обычную шину.
# WAYLAND_DISPLAY внутри обязан указывать на виртуальный экран: с пустым программа сама нашла бы wayland-0 — окно на мониторе.
set -u
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}      # у службы и входа по ssh переменной может не быть
dir=$(mktemp -d "$XDG_RUNTIME_DIR/sepia-screen.XXXXXX") || { echo "нет папки $XDG_RUNTIME_DIR: виртуальный экран не поднять"; exit 70; }
sock=wl-$(basename "$dir"); home=${WAYLAND_DISPLAY:-wayland-0}
trap 'rm -rf "$dir"; rm -f "$XDG_RUNTIME_DIR/$sock" "$XDG_RUNTIME_DIR/$sock.lock"' EXIT      # убитый kwin свой сокет не убирает
cat > "$dir/bus.conf" <<'X'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
X
{ printf '#!/usr/bin/env bash\nexport DBUS_SESSION_BUS_ADDRESS=%q WAYLAND_DISPLAY=%q\nexec > %q 2>&1\n' "${DBUS_SESSION_BUS_ADDRESS:-}" "$sock" "$dir/out"
  printf 'if [ "$WAYLAND_DISPLAY" = %q ] || [ -z "${DISPLAY:-}" ] || [ "$DISPLAY" = %q ]; then echo "виртуальный экран не поднялся"; echo 71 > %q; exit 71; fi\n' "$home" "${DISPLAY:-нет}" "$dir/rc"
  printf '%q ' "$@"; printf '\necho $? > %q\n' "$dir/rc"; } > "$dir/session.sh"; chmod +x "$dir/session.sh"
mkfifo "$dir/out"; cat "$dir/out" & reader=$!
tree() { local c; for c in $(pgrep -P "$1"); do tree "$c"; echo "$c"; done; }
trap 'trap - TERM INT; all=$(tree $$); kill $all 2>/dev/null; sleep 2; kill -9 $all 2>/dev/null; exit 143' TERM INT      # остановили нас — программа и экран не остаются жить; на мягкий сигнал Unity выходит через десятки секунд
exec 9<>"$dir/out"      # держим трубу открытой: программа может так и не начаться
env -u DISPLAY -u WAYLAND_DISPLAY \
  dbus-run-session --config-file="$dir/bus.conf" -- kwin_wayland --virtual --width 1920 --height 1080 --xwayland --no-lockscreen --no-global-shortcuts \
  --socket "$sock" --exit-with-session "$dir/session.sh" > "$dir/kwin.log" 2>&1 9>&- &
wait $!
exec 9>&-
for _ in 1 2 3 4 5; do kill -0 "$reader" 2>/dev/null || break; sleep .2; done; kill "$reader" 2>/dev/null      # программа могла оставить службу, которая держит трубу
[ -f "$dir/rc" ] || { echo "kwin не запустил программу:"; tail -n 15 "$dir/kwin.log"; }
exit "$(cat "$dir/rc" 2>/dev/null || echo 70)"
