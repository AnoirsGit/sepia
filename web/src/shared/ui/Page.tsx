import type { ReactNode } from 'react'

// Ширину выбирает содержимое, а не вид страницы: списки и формы читаются в 1200 px, картинкам нужен весь экран.
const WIDTH = { default: 'max-w-[1200px]', full: 'max-w-[1800px]' }

/** Страница: заголовок с пояснением слева, действия справа, ниже — содержимое. */
export function Page({ title, note, aside, size = 'default', children }: { title?: ReactNode; note?: ReactNode; aside?: ReactNode; size?: keyof typeof WIDTH; children: ReactNode }) {
  return (
    <div className={`mx-auto w-full ${WIDTH[size]} px-4 py-5 md:px-8 md:py-8`}>
      {title && (
        <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-[20px] font-medium leading-7 [overflow-wrap:anywhere]">{title}</h1>
            {note && <div className="mt-1 text-[13px] text-mute">{note}</div>}
          </div>
          {aside && <div className="flex flex-wrap items-center gap-2">{aside}</div>}
        </header>
      )}
      {children}
    </div>
  )
}
