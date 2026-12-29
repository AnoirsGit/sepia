import type { ReactNode } from 'react'

export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2.5 mt-8 flex items-center justify-between gap-3 first:mt-0">
      <h2 className="text-[14px] font-medium">{children}</h2>
      {aside}
    </div>
  )
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error'; children: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={`rounded-lg border px-4 py-2.5 text-[13px] ${tone === 'error' ? 'border-st-fail/40 bg-st-fail/8 text-st-fail' : 'border-line bg-panel text-mute'}`}>
      {children}
    </div>
  )
}
