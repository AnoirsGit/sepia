import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { VideoCheck, VideoFilm } from '@contract'
import { api, errorText } from '@/shared/api'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { StateBadge, toneBg, toneText } from '@/shared/ui/StateBadge'
import { formatBytes, formatDuration, formatShortDate } from '@/shared/lib/format'
import { chapterAt, clock, displayTitle, FINDING, formatLabel, groupByLesson, VERDICT } from './lib/films'

/**
 * Ролики (видеолиния): что собрано в data/video/<курс>/<урок>/out. Слева список по урокам, справа плеер с главами и
 * итог проверки перед публикацией. Только смотреть: рендер отсюда не запускается (docs/notes.md — следующий шаг).
 * Выбранный ролик — в адресе (?id=), чтобы ссылку можно было открыть с телефона.
 */
export function VideosPage() {
  const [films, setFilms] = useState<VideoFilm[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    let dead = false
    api.listVideos().then((x) => { if (!dead) setFilms(x) }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
  }, [])
  const selected = films?.find((f) => f.id === params.get('id')) ?? films?.[0] ?? null
  const pick = (id: string) => setParams({ id }, { replace: true })

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-lg font-semibold">Ролики</h1>
        <span className="text-[13px] text-mute">собранные <code>npm run video</code>; собрать заново — пока из терминала</span>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!films && !error && <p className="text-mute">Ищу ролики…</p>}
      {films && films.length === 0 && (
        <Notice>Собранных роликов нет. Они появятся здесь после <code>npm run video -- &lt;урок.md&gt;</code>: файлы ложатся в data/video/&lt;курс&gt;/&lt;урок&gt;/out.</Notice>
      )}
      {films && selected && (
        <div className="grid gap-5 lg:grid-cols-[minmax(16rem,22rem)_1fr]">
          <FilmList films={films} selectedId={selected.id} onPick={pick} />
          <FilmView key={selected.id} film={selected} />
        </div>
      )}
    </>
  )
}

function FilmList({ films, selectedId, onPick }: { films: VideoFilm[]; selectedId: string; onPick: (id: string) => void }) {
  return (
    <nav aria-label="Ролики" className="flex flex-col gap-4 lg:order-none">
      {groupByLesson(films).map((g) => (
        <div key={g.lesson}>
          <h2 className="mb-1.5 break-all font-mono text-[12px] text-mute">{g.lesson}</h2>
          <Panel className="divide-y divide-line overflow-hidden">
            {g.films.map((f) => (
              <button key={f.id} type="button" onClick={() => onPick(f.id)} aria-current={f.id === selectedId ? 'true' : undefined}
                className={`block w-full cursor-pointer px-3 py-2.5 text-left ${f.id === selectedId ? 'bg-accent-soft' : 'hover:bg-raise'}`}>
                <span className={`block truncate ${f.id === selectedId ? 'font-medium text-accent' : ''}`}>{displayTitle(f)}</span>
                <span className="mt-0.5 flex flex-wrap gap-x-3 text-[12px] text-mute">
                  <span>{formatLabel(f)}</span>
                  <span className="num">{f.seconds === null ? '—' : clock(f.seconds)}</span>
                  {f.chapters.length > 0 && <span>{f.chapters.length} гл.</span>}
                  <span className="num">{formatShortDate(f.madeAt)}</span>
                </span>
              </button>
            ))}
          </Panel>
        </div>
      ))}
    </nav>
  )
}

function FilmView({ film }: { film: VideoFilm }) {
  const video = useRef<HTMLVideoElement>(null)
  const [time, setTime] = useState(0)
  const current = chapterAt(film.chapters, time)
  const seek = (s: number) => {
    const v = video.current
    if (!v) return
    v.currentTime = s
    void v.play().catch(() => { /* браузер может не дать играть без жеста — время всё равно перемотано */ })
  }
  const reel = film.format === 'reel'

  return (
    <div className="min-w-0">
      <h2 className="mb-1 text-[17px] font-semibold">{displayTitle(film)}</h2>
      <p className="mb-3 flex flex-wrap gap-x-4 text-[13px] text-mute">
        <span className="font-mono">{film.name}.mp4</span>
        <span>{formatLabel(film)}{film.width && film.height ? `, ${film.width}×${film.height}` : ''}</span>
        <span>{film.seconds === null ? 'длина неизвестна' : formatDuration(film.seconds)}</span>
        <span>{formatBytes(film.bytes)}</span>
        <span>собран {formatShortDate(film.madeAt)}</span>
      </p>
      {/* Перемотка работает, потому что сервер отдаёт файл кусками (Range); preload=metadata не тянет весь файл. */}
      <div className={`overflow-hidden rounded-md border border-line bg-black ${reel ? 'mx-auto max-w-[24rem]' : ''}`}>
        <video ref={video} src={api.videoUrl(film.id)} controls preload="metadata" playsInline
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          className={`block w-full ${reel ? 'aspect-[9/16]' : 'aspect-video'}`} />
      </div>

      {film.chapters.length > 0 && (
        <>
          <SectionTitle>Главы · {film.chapters.length}</SectionTitle>
          <Panel className="divide-y divide-line">
            {film.chapters.map((c, i) => (
              <button key={i} type="button" onClick={() => seek(c.start)} aria-current={i === current ? 'true' : undefined}
                className={`grid w-full cursor-pointer grid-cols-[4.5rem_1fr_auto] gap-3 px-3 py-2 text-left ${i === current ? 'bg-accent-soft' : 'hover:bg-raise'}`}>
                <span className={`num ${i === current ? 'text-accent' : 'text-mute'}`}>{clock(c.start)}</span>
                <span className={i === current ? 'font-medium' : ''}>{c.title}</span>
                <span className="num text-[12px] text-mute">{formatDuration(c.end - c.start)}</span>
              </button>
            ))}
          </Panel>
        </>
      )}

      <CheckPanel film={film} />
    </div>
  )
}

/** Итог `npm run video:check` по ролику: общий вывод словом и цветом, ниже — каждая проверка, красное и жёлтое сверху. */
function CheckPanel({ film }: { film: VideoFilm }) {
  const [check, setCheck] = useState<VideoCheck | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let dead = false
    api.videoCheck(film.id).then((x) => { if (!dead) setCheck(x) }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
  }, [film.id])
  const order = { fail: 0, warn: 1, ok: 2 }

  return (
    <>
      <SectionTitle aside={check && <span className="num text-[12px] text-mute">проверено {formatShortDate(check.checkedAt)}</span>}>Перед публикацией</SectionTitle>
      {error && <Notice tone="error">{error}</Notice>}
      {!check && !error && (
        <Notice>Проверяю… ffmpeg слушает звук и снимает стоп-кадры: для короткого ролика — секунды, для фильма-курса — до минуты.</Notice>
      )}
      {check?.error && <Notice>{check.error}</Notice>}
      {check?.verdict && (
        <Panel>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-3">
            <span className="text-[15px]"><StateBadge tone={VERDICT[check.verdict].tone} label={VERDICT[check.verdict].label} /></span>
            <span className="text-[13px] text-mute">{VERDICT[check.verdict].hint}</span>
          </div>
          <ul className="divide-y divide-line">
            {[...check.findings].sort((a, b) => order[a.verdict] - order[b.verdict]).map((f, i) => (
              <li key={i} className="grid gap-x-3 px-4 py-2 sm:grid-cols-[7.5rem_9rem_1fr]">
                <span className={`inline-flex items-center gap-1.5 text-[13px] font-medium ${toneText(VERDICT[f.verdict].tone)}`}>
                  <span aria-hidden className={`size-2 rounded-full ${toneBg(VERDICT[f.verdict].tone)}`} />{FINDING[f.verdict]}
                </span>
                <span className="font-medium">{f.check}</span>
                <span className="text-[13px] text-mute">{f.detail}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  )
}
