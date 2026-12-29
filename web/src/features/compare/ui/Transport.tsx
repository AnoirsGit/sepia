import { SPEEDS, timecode } from '../lib/video'
import { IconLoop, IconMute, IconPause, IconPlay, IconSound, IconStepBack, IconStepFwd } from '@/shared/ui/icons'
import type { useVideoSync } from './useVideoSync'

type Sync = ReturnType<typeof useVideoSync>
export type AudioSide = 'a' | 'b' | 'off'

const btn = 'btn btn-plain btn-icon !text-ink'

/** Один пульт на оба ролика: играть, перемотка, кадр, повтор, скорость, и чей звук слышно. */
export function Transport({ sync, audio, onAudio }: { sync: Sync; audio: AudioSide; onAudio: (a: AudioSide) => void }) {
  const { playing, time, duration, speed, loop } = sync
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel p-2" role="group" aria-label="Управление видео">
      <button type="button" className={btn} onClick={sync.toggle} aria-label={playing ? 'Пауза' : 'Играть'}>{playing ? <IconPause /> : <IconPlay />}</button>
      <button type="button" className={btn} onClick={() => sync.step(-1)} aria-label="Кадр назад"><IconStepBack /></button>
      <button type="button" className={btn} onClick={() => sync.step(1)} aria-label="Кадр вперёд"><IconStepFwd /></button>
      <input
        type="range" min={0} max={duration || 1} step={0.01} value={Math.min(time, duration || 1)}
        onChange={(e) => sync.seek(Number(e.target.value))} aria-label="Перемотка"
        className="min-w-32 flex-1"
      />
      <span className="num text-[12px] text-mute">{timecode(time)} / {timecode(duration)}</span>
      <button type="button" className={btn} aria-pressed={loop} onClick={() => sync.setLoop(!loop)} aria-label="Повтор"><IconLoop /></button>
      <label className="flex items-center gap-1 text-mute">
        <span className="sr-only">Скорость</span>
        <select value={speed} onChange={(e) => sync.setSpeed(Number(e.target.value))} className="field num !w-auto">
          {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
      </label>
      <div className="flex items-center gap-1.5">
        <span className="text-mute">{audio === 'off' ? <IconMute /> : <IconSound />}</span>
        <div className="seg" role="group" aria-label="Звук">
        {(['a', 'b', 'off'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={audio === k} onClick={() => onAudio(k)}>
            {k === 'off' ? 'выкл' : k === 'a' ? 'А' : 'Б'}
          </button>
        ))}
        </div>
      </div>
    </div>
  )
}
