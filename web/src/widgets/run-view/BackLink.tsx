import { Link } from 'react-router'
import { IconChevronLeft } from '@/shared/ui/icons'

/** Назад — только на телефоне: на компьютере над страницей уже есть дорога «Работы / …» (app/crumbs.ts). */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <div className="-mb-4 px-2 pt-2 md:hidden">
      <Link to={to} className="btn btn-plain !gap-1 !pl-1.5"><IconChevronLeft />{label}</Link>
    </div>
  )
}
