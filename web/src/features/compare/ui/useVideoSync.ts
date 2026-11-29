import { useCallback, useEffect, useRef, useState } from 'react'
import { clampTime, masterIndex, needsSeek, stepTime } from '../lib/video'

/**
 * Один «пульт» на все ролики окна: играть, перемотка, шаг по кадру, повтор, скорость.
 * Элементы <video> регистрируются под ключами ('a', 'b' или 'g-<вариант>'); первый из них (или тот, чей звук включён)
 * считается главным, остальные подтягиваются к нему, если разошлись больше порога.
 */
export function useVideoSync(audibleKey: string | null, fps = 24) {
  const els = useRef(new Map<string, HTMLVideoElement>())
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeedState] = useState(1)
  const [loop, setLoopState] = useState(true)
  const [count, setCount] = useState(0)
  const state = useRef({ playing: false, speed: 1, loop: true })

  const all = () => [...els.current.values()]
  const master = () => {
    const keys = [...els.current.keys()]
    const i = masterIndex(audibleKey ? keys.indexOf(audibleKey) : null, keys.length)
    return els.current.get(keys[i] ?? '') ?? null
  }

  const register = useCallback((key: string, el: HTMLVideoElement | null) => {
    if (el) {
      els.current.set(key, el)
      el.playbackRate = state.current.speed
      el.loop = state.current.loop
      const m = [...els.current.values()].find((v) => v !== el)
      if (m) el.currentTime = m.currentTime
      if (state.current.playing) void el.play().catch(() => {})
    } else els.current.delete(key)
    setCount(els.current.size)
  }, [])

  // Цикл подтяжки: ~15 раз в секунду обновляем время для полосы, а рассинхрон гасим на каждом кадре.
  useEffect(() => {
    let raf = 0
    let last = 0
    const loopFn = (ts: number) => {
      const m = master()
      if (m) {
        for (const v of all()) if (v !== m && needsSeek(m.currentTime, v.currentTime) && !v.seeking) v.currentTime = m.currentTime
        if (ts - last > 66) {
          last = ts
          setTime(m.currentTime)
          const d = Math.min(...all().map((v) => (Number.isFinite(v.duration) ? v.duration : Infinity)))
          setDuration(Number.isFinite(d) ? d : 0)
          if (state.current.playing && m.ended && !state.current.loop) { state.current.playing = false; setPlaying(false) }
        }
      }
      raf = requestAnimationFrame(loopFn)
    }
    raf = requestAnimationFrame(loopFn)
    return () => cancelAnimationFrame(raf)
    // master() читает актуальные ref'ы, пересоздавать цикл при смене звука незачем, кроме ключа главного
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audibleKey])

  const play = useCallback(() => {
    state.current.playing = true; setPlaying(true)
    for (const v of els.current.values()) void v.play().catch(() => {})
  }, [])
  const pause = useCallback(() => {
    state.current.playing = false; setPlaying(false)
    for (const v of els.current.values()) v.pause()
  }, [])
  const toggle = useCallback(() => (state.current.playing ? pause() : play()), [play, pause])
  const seek = useCallback((t: number) => {
    for (const v of els.current.values()) v.currentTime = clampTime(t, v.duration)
    setTime(t)
  }, [])
  const step = useCallback((dir: 1 | -1) => {
    pause()
    const m = master()
    if (m) seek(stepTime(m.currentTime, dir, m.duration, fps))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pause, seek, fps])
  const setSpeed = useCallback((s: number) => {
    state.current.speed = s; setSpeedState(s)
    for (const v of els.current.values()) v.playbackRate = s
  }, [])
  const setLoop = useCallback((on: boolean) => {
    state.current.loop = on; setLoopState(on)
    for (const v of els.current.values()) v.loop = on
  }, [])

  return { register, playing, time, duration, speed, loop, count, toggle, play, pause, seek, step, setSpeed, setLoop }
}
