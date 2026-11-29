import { SPEEDS, timecode } from '../lib/video'
import { IconLoop, IconMute, IconPause, IconPlay, IconSound, IconStepBack, IconStepFwd } from '@/shared/ui/icons'
import type { useVideoSync } from './useVideoSync'

type Sync = ReturnType<typeof useVideoSync>
export type AudioSide = 'a' | 'b' | 'off'

const btn = 'grid size-9 min-h-9 cursor-pointer place-items-center rounded-md border border-line text-ink hover:bg-raise'

/** Один пульт на оба ролика: играть, перемотка, кадр, повтор, скорость, и чей звук слышно. */
export function Transport({ sync, audio, onAudio }: { sync: Sync; audio: AudioSide; onAudio: (a: AudioSide) => void }) {
  const { playing, time, duration, speed, loop } = sync
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-panel p-2" role="group" aria-label="Управление видео">
      <button type="button" className={btn} onClick={sync.toggle} aria-label={playing ? 'Пауза' : 'Играть'}>{playing ? <IconPause /> : <IconPlay />}</button>
      <button type="button" className={btn} onClick={() => sync.step(-1)} aria-label="Кадр назад"><IconStepBack /></button>
      <button type="button" className={btn} onClick={() => sync.step(1)} aria-label="Кадр вперёд"><IconStepFwd /></button>
      <input
        type="range" min={0} max={duration || 1} step={0.01} value={Math.min(time, duration || 1)}
        onChange={(e) => sync.seek(Number(e.target.value))} aria-label="Перемотка"
        className="min-w-32 flex-1 accent-[var(--accent)]"
      />
      <span className="num text-[12px] text-mute">{timecode(time)} / {timecode(duration)}</span>
      <button type="button" className={`${btn} ${loop ? 'border-accent text-accent' : ''}`} aria-pressed={loop} onClick={() => sync.setLoop(!loop)} aria-label="Повтор"><IconLoop /></button>
      <label className="flex items-center gap-1 text-mute">
        <span className="sr-only">Скорость</span>
        <select value={speed} onChange={(e) => sync.setSpeed(Number(e.target.value))} className="num min-h-9 rounded-md border border-line bg-panel px-1.5 text-ink">
          {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
      </label>
      <div className="flex items-center gap-1" role="group" aria-label="Звук">
        <span className="text-mute">{audio === 'off' ? <IconMute /> : <IconSound />}</span>
        {(['a', 'b', 'off'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={audio === k} onClick={() => onAudio(k)}
            className={`min-h-9 cursor-pointer rounded-md border px-2 ${audio === k ? 'border-accent bg-accent-soft text-accent' : 'border-line text-mute hover:bg-raise'}`}>
            {k === 'off' ? 'выкл' : k === 'a' ? 'А' : 'Б'}
          </button>
        ))}
      </div>
    </div>
  )
}
