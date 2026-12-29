/** Скопировать текст. По http в домашней сети `navigator.clipboard` недоступен — тогда через скрытое поле. */
export async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text) } catch {
    const t = document.createElement('textarea')
    const back = document.activeElement as HTMLElement | null
    t.value = text
    document.body.appendChild(t)
    t.select()
    document.execCommand('copy')
    t.remove()
    back?.focus({ preventScroll: true }) // поле забрало фокус: без возврата клавиши просмотра оказались бы «снаружи»
  }
}
