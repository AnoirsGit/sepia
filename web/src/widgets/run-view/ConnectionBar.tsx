/** Поток оборвался — говорим словами, что делаем сами: после возврата список дополнится с того же места. */
export function ConnectionBar({ reconnecting }: { reconnecting: boolean }) {
  if (!reconnecting) return null
  return (
    <div role="alert" className="mb-4 rounded-lg border border-st-cancelling/40 bg-st-cancelling/8 px-4 py-2.5 text-[13px] text-st-cancelling">
      Связь потеряна, переподключаюсь. Когда вернётся, список событий дополнится с того же места, без пропусков.
    </div>
  )
}
