import type { ReactNode } from 'react'

export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-md border border-line bg-panel ${className}`}>{children}</section>
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 mt-6 flex items-center justify-between gap-3 first:mt-0">
      <h2 className="text-[11px] font-semibold uppercase tracking-widest text-mute">{children}</h2>
      {aside}
    </div>
  )
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error'; children: ReactNode }) {
  return (
    <p role={tone === 'error' ? 'alert' : undefined} className={`rounded-md border px-3 py-2 ${tone === 'error' ? 'border-st-fail/50 text-st-fail' : 'border-line text-mute'}`}>
      {children}
    </p>
  )
}
