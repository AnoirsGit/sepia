// Состояние — всегда слово И цвет (docs/ui.md). Цвет без слова не показываем.
export type Tone = 'running' | 'queued' | 'approval' | 'cancelling' | 'ok' | 'fail' | 'stopped' | 'unknown'

// Полные литералы, а не сборка строки: иначе Tailwind не увидит классы и не сгенерирует их.
const TEXT: Record<Tone, string> = {
  running: 'text-st-running', queued: 'text-st-queued', approval: 'text-st-approval', cancelling: 'text-st-cancelling',
  ok: 'text-st-ok', fail: 'text-st-fail', stopped: 'text-st-stopped', unknown: 'text-st-unknown',
}
const DOT: Record<Tone, string> = {
  running: 'bg-st-running', queued: 'bg-st-queued', approval: 'bg-st-approval', cancelling: 'bg-st-cancelling',
  ok: 'bg-st-ok', fail: 'bg-st-fail', stopped: 'bg-st-stopped', unknown: 'bg-st-unknown',
}
export const toneText = (t: Tone) => TEXT[t]
export const toneBg = (t: Tone) => DOT[t]

export function StateBadge({ tone, label, pulse }: { tone: Tone; label: string; pulse?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${TEXT[tone]}`}>
      <span aria-hidden className={`size-2 rounded-full ${DOT[tone]} ${pulse ? 'animate-pulse' : ''}`} />
      {label}
    </span>
  )
}
