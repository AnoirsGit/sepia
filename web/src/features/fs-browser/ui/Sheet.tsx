import { useEffect, useRef, type ReactNode } from 'react'
import { IconClose } from '@/shared/ui/icons'

/**
 * Окно выбора: на телефоне — на весь экран с главной кнопкой внизу, на компьютере — по центру.
 * Открытие кладёт запись в историю браузера, поэтому жест «назад» закрывает окно, а не уходит со страницы.
 */
export function Sheet({ title, onClose, children, footer, label }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; label?: string }) {
  const popped = useRef(false)
  const pushed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    // Запись в историю — на следующем тике: StrictMode монтирует эффект дважды подряд, и без отсрочки
    // первая запись «съела» бы своё же «назад». Состояние роутера копируем, чтобы он не принял запись за переход.
    const t = setTimeout(() => {
      history.pushState({ ...(history.state as object | null), sepiaSheet: true }, '')
      pushed.current = true
    }, 0)
    const onPop = () => { popped.current = true; onCloseRef.current() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('popstate', onPop)
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      clearTimeout(t)
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      // Закрыли кнопкой, а не жестом: убираем свою запись, чтобы «назад» потом не оказалось лишним.
      if (pushed.current && !popped.current && (history.state as { sepiaSheet?: boolean } | null)?.sepiaSheet) history.back()
    }
  }, [])

  function close() {
    if (pushed.current && !popped.current) history.back() // popstate позовёт onClose
    else onCloseRef.current()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/50 md:items-center md:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div role="dialog" aria-modal="true" aria-label={label ?? title}
        className="flex min-h-0 w-full max-w-3xl flex-col bg-bg md:max-h-[90vh] md:rounded-lg md:border md:border-line"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[16px] font-semibold">{title}</h2>
          <button type="button" onClick={close} aria-label="Закрыть" className="grid size-9 cursor-pointer place-items-center rounded-md text-mute hover:bg-raise hover:text-ink"><IconClose /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        <footer className="border-t border-line bg-panel px-4 pt-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>{footer}</footer>
      </div>
    </div>
  )
}
