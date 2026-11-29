import { screenStages } from '@/shared/api'
import { Panel } from '@/shared/ui/Panel'

export function JournalPage() {
  return (
    <>
      <h1 className="mb-4 text-lg font-semibold">Журнал</h1>
      <Panel className="p-4">
        <p className="font-medium">Появится на шаге {screenStages.journal}.</p>
        <p className="mt-2 text-mute">
          Здесь будет: сколько прогонов закончилось каждым исходом, причины сбоев по видам и секунды карты по
          пайплайнам за день и за неделю.
        </p>
      </Panel>
    </>
  )
}
