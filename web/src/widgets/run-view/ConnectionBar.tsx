import { useConnection } from '@/shared/api'

/** Поток оборвался — говорим словами, что делаем сами: после возврата список дополнится с того же места. */
export function ConnectionBar() {
  const state = useConnection((s) => s.state)
  if (state !== 'lost') return null
  return (
    <div role="alert" className="mb-3 rounded-md border border-st-cancelling/60 px-3 py-2 text-st-cancelling">
      Связь потеряна, переподключаюсь. Когда вернётся, список событий дополнится с того же места, без пропусков.
    </div>
  )
}
