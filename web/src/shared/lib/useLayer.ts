import { useCallback, useEffect, useRef } from 'react'

// Открытые слои по порядку: Esc закрывает верхний, а не все сразу.
const stack: symbol[] = []

/**
 * Слой поверх страницы (окно выбора, проводник). Закрывается Esc, кнопкой и жестом «назад»: открытие кладёт запись в
 * историю браузера, иначе «назад» на телефоне уводило бы со страницы вместе с несохранённым выбором.
 * Возвращает `close` — закрывать надо ею, она же убирает свою запись из истории.
 */
export function useLayer(onClose: () => void, opts: { lock?: boolean } = {}): () => void {
  const popped = useRef(false)
  const pushed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const lock = opts.lock ?? true

  const close = useCallback(() => {
    if (pushed.current && !popped.current) history.back() // popstate позовёт onClose
    else onCloseRef.current()
  }, [])

  useEffect(() => {
    const me = Symbol('layer')
    stack.push(me)
    // Запись в историю — на следующем тике: StrictMode монтирует эффект дважды подряд, и без отсрочки
    // первая запись «съела» бы своё же «назад». Состояние роутера копируем, чтобы он не принял запись за переход.
    const t = setTimeout(() => {
      history.pushState({ ...(history.state as object | null), sepiaSheet: true }, '')
      pushed.current = true
    }, 0)
    const top = () => stack[stack.length - 1] === me
    const onPop = () => { if (top()) { popped.current = true; onCloseRef.current() } }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && top() && !e.defaultPrevented) { e.preventDefault(); close() } }
    window.addEventListener('popstate', onPop)
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    if (lock) document.body.style.overflow = 'hidden'
    return () => {
      clearTimeout(t)
      stack.splice(stack.indexOf(me), 1)
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('keydown', onKey)
      if (lock) document.body.style.overflow = overflow
      // Закрыли не жестом: убираем свою запись, чтобы «назад» потом не оказалось лишним.
      if (pushed.current && !popped.current && (history.state as { sepiaSheet?: boolean } | null)?.sepiaSheet) history.back()
    }
  }, [close, lock])

  return close
}
