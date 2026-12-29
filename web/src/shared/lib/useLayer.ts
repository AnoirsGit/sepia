import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { trapTab } from './focus'

// Открытые слои по порядку: Esc закрывает верхний, а не все сразу.
const stack: Array<{ close: () => void }> = []
// Дела, которым открытое окно мешает: ждут, пока закроются все (см. `afterLayers`).
let waiting: Array<() => void> = []

function flush(): void {
  if (!waiting.length) return
  if (stack.length) { stack[stack.length - 1]!.close(); return } // под закрытым нашлось ещё одно
  const list = waiting
  waiting = []
  for (const f of list) f()
}

/**
 * Закрыть все окна и только потом сделать дело. Нужно тому, кто сам меняет адрес: у открытого окна в истории браузера
 * лежит своя запись, и адрес, поставленный поверх неё, пропал бы вместе с окном.
 */
export function afterLayers(fn: () => void): void {
  if (!stack.length) { fn(); return }
  waiting.push(fn)
  stack[stack.length - 1]!.close()
}

/**
 * Слой поверх страницы (окно выбора, проводник). Закрывается Esc, кнопкой и жестом «назад»: открытие кладёт запись в
 * историю браузера, иначе «назад» на телефоне уводило бы со страницы вместе с несохранённым выбором.
 * Возвращает `close` — закрывать надо ею, она же убирает свою запись из истории. `trap` — где держать фокус по Tab.
 */
export function useLayer(onClose: () => void, opts: { lock?: boolean; trap?: RefObject<HTMLElement | null> } = {}): () => void {
  const popped = useRef(false)
  const pushed = useRef(false)
  const closing = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const lock = opts.lock ?? true
  const trap = opts.trap

  const close = useCallback(() => {
    // «Назад» отрабатывает не сразу. Второе нажатие в этот миг (двойной щелчок мимо окна) ушло бы уже со страницы.
    if (closing.current) return
    if (pushed.current && !popped.current) { closing.current = true; history.back() } // popstate позовёт onClose
    else onCloseRef.current()
  }, [])

  useEffect(() => {
    const me = { close }
    stack.push(me)
    // Запись в историю — на следующем тике: StrictMode монтирует эффект дважды подряд, и без отсрочки
    // первая запись «съела» бы своё же «назад». Состояние роутера копируем, чтобы он не принял запись за переход.
    const t = setTimeout(() => {
      history.pushState({ ...(history.state as object | null), sepiaSheet: true }, '')
      pushed.current = true
    }, 0)
    const top = () => stack[stack.length - 1] === me
    const onPop = () => { if (top()) { popped.current = true; onCloseRef.current() } }
    const onKey = (e: KeyboardEvent) => {
      if (!top()) return
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close() }
      if (e.key === 'Tab' && trap?.current) trapTab(e, trap.current)
    }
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
      const back = pushed.current && !popped.current && !!(history.state as { sepiaSheet?: boolean } | null)?.sepiaSheet
      if (back && !closing.current) history.back()
      // Ждущие дела — после того, как запись окна ушла из истории.
      if (back) window.addEventListener('popstate', () => setTimeout(flush, 0), { once: true })
      else setTimeout(flush, 0)
    }
  }, [close, lock, trap])

  return close
}
