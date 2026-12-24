// Кто остался от попытки вне её группы процессов. Многие программы запускают помощников (браузер, демон) в своей группе
// или сеансе: сигнал группе попытки их не задевает, и карта осталась бы занятой, хотя замок уже отпущен.
// Своих узнаём по меткам окружения `SEPIA_RUN_ID` и `SEPIA_ATTEMPT`: их наследует каждый потомок, а больше ни у кого
// такой пары нет. Модуль без зависимостей: его зовёт и сторож. Не Linux (нет /proc) — ничего не делает.
import { readdirSync, readFileSync } from 'node:fs'

/** SIGKILL всем процессам попытки, где бы они ни были. Повторяем, пока находятся: убитый мог успеть родить нового. */
export function killLeftovers(marks: Record<string, string> | undefined): void {
  const want = ['SEPIA_RUN_ID', 'SEPIA_ATTEMPT'].map((k) => (marks?.[k] ? `${k}=${marks[k]}` : null))
  if (want.includes(null)) return
  for (let round = 0; round < 5; round++) {
    let found = 0
    let pids: string[] = []
    try { pids = readdirSync('/proc').filter((x) => /^\d+$/.test(x)) } catch { return }
    for (const pid of pids) {
      if (Number(pid) === process.pid) continue
      try {
        const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0') // чужой, уже вышел или зомби — не прочтётся или пусто
        if (want.every((w) => env.includes(w!))) { process.kill(Number(pid), 'SIGKILL'); found++ }
      } catch { /* не наш */ }
    }
    if (!found) return
  }
}
