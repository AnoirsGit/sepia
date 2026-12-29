import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLayer } from '@/shared/lib/useLayer'
import { IconClose } from '@/shared/ui/icons'

/**
 * Окно выбора: на телефоне — на весь экран с главной кнопкой внизу, на компьютере — по центру. Рисуется в body: внутри
 * липкой панели задания у него был бы её слой, и лента результатов легла бы поверх окна.
 */
export function Sheet({ title, onClose, children, footer, label }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; label?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const close = useLayer(onClose, { trap: box })
  // Фокус — в окно, а при закрытии обратно на кнопку, которая его открыла: иначе с клавиатуры человек остаётся под окном.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    box.current?.focus({ preventScroll: true })
    return () => back?.focus({ preventScroll: true })
  }, [])

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/50 md:items-center md:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label ?? title}
        className="flex outline-none min-h-0 w-full max-w-3xl flex-col bg-bg md:max-h-[90vh] md:overflow-hidden md:rounded-2xl md:border md:border-line md:shadow-[var(--shadow)]"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[14px] font-medium">{title}</h2>
          <button type="button" onClick={close} aria-label="Закрыть" className="btn btn-plain btn-icon -mr-2"><IconClose /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        <footer className="border-t border-line bg-head px-4 pt-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>{footer}</footer>
      </div>
    </div>,
    document.body,
  )
}
