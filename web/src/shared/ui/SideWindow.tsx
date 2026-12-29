import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLayer } from '@/shared/lib/useLayer'
import { IconClose } from './icons'

/**
 * Окно выбора рядом с панелью: на компьютере — сразу справа от неё, панель остаётся видна; на телефоне — снизу.
 * Закрывают Esc, крестик, щелчок мимо и «назад». `wide` — для картинок (стили), узкое — для списков (модели).
 */
export function SideWindow({ title, onClose, wide = false, aside, footer, children }: { title: string; onClose: () => void; wide?: boolean; aside?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const close = useLayer(onClose, { lock: false, trap: box })
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    // Фокус — на выбранное, а нет его — на первое, что можно нажать: стрелкой и Tab продолжаешь оттуда, где стоишь.
    const el = box.current?.querySelector<HTMLElement>('[data-body] [aria-pressed="true"], [data-body] input, [data-body] button')
    el?.focus({ preventScroll: false })
    return () => back?.focus({ preventScroll: true })
  }, [])
  return createPortal(
    <div className="fixed inset-0 z-40 max-lg:bg-black/60" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title}
        className={`pop menu-in absolute flex flex-col overflow-hidden max-lg:inset-x-0 max-lg:bottom-0 max-lg:max-h-[85dvh] max-lg:rounded-b-none lg:left-[calc(var(--job-w)+1.25rem)] lg:top-16 lg:max-h-[calc(100dvh-5rem)] ${wide ? 'lg:w-[600px]' : 'lg:w-[400px]'}`}>
        <header className="flex items-center gap-2 border-b border-line py-2 pl-4 pr-2">
          <h2 className="min-w-0 flex-1 text-[15px] font-medium">{title}</h2>
          {aside}
          <button type="button" onClick={close} aria-label="Закрыть" className="btn btn-plain btn-icon"><IconClose /></button>
        </header>
        <div data-body className="min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
        {footer && <footer className="flex items-center gap-2 border-t border-line px-4 py-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}
