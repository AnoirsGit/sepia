// План фильма: манифест + озвучка + профиль → свойства композиции, все длины уже в кадрах.
// Чистый расчёт без файлов: его же зовёт calculateMetadata в браузере, поэтому импортов `node:` здесь нет.
import { sceneArt } from '../art/check.ts'
import { deriveArt } from '../art/derive.ts'
import type { Art, FilmFrames, FilmScene, PlanFilm, Scene } from '../contract.ts'
import { sceneBricks } from './bricks.ts'
import { splitCaptions } from './captions.ts'
import { brickHoldSeconds } from './scenes.ts'
import { LABELS } from './labels.ts'

export const filmFrames: FilmFrames = (props) => props.scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0)

/** Где лежит картинка в public-папке рендера: `make` копирует `art/<file>` из папки урока туда же. */
export const ART_PUBLIC_DIR = 'art'

export const planFilm: PlanFilm = ({ manifest, voice, profile, reel, art }) => {
  // Озвучка от старого текста урока даст ролик, где голос и субтитры говорят разное, — лучше остановиться.
  if (voice.lessonId !== manifest.id || voice.sourceSha256 !== manifest.source.sha256) {
    throw new Error(`озвучка снята с другой версии урока: озвучите «${manifest.id}» заново`)
  }
  // Запись о сцене, которой нет, — почти всегда сдвиг номеров после правки урока: кадры уехали бы в чужие сцены.
  for (const key of Object.keys(art?.scenes ?? {})) {
    if (!manifest.scenes.some((s) => String(s.number) === key)) {
      throw new Error(`раскадровка: сцены ${key} в уроке «${manifest.id}» нет (сцен ${manifest.scenes.length})`)
    }
  }
  const labels = LABELS[manifest.language]
  if (!labels) throw new Error(`нет подписей кадра для языка «${manifest.language}»: добавьте их в src/film/labels.ts`)

  // Кусок фильма — сцена и реплика, которая в ней звучит. У ролика это все сцены целиком,
  // у рилса — его строки таблицы нарезки: сцена бывает обрезана «до слов» и звучит своей репликой.
  let parts: { scene: Scene; lineId: string; narration: string }[]
  let title: string
  let overlay: string | null
  if (reel === null) {
    parts = manifest.scenes.map((scene) => ({ scene, lineId: scene.lineId, narration: scene.narration }))
    title = manifest.header.titles[0]
    overlay = null
  } else {
    const found = manifest.reels.find((r) => r.number === reel)
    if (!found) throw new Error(`рилс ${reel}: такого нет в таблице нарезки урока «${manifest.id}»`)
    // Разбор уже проверил, что сцена куска существует, поэтому `!` здесь не прячет ошибку.
    parts = found.parts.map((part) => ({
      scene: manifest.scenes.find((s) => s.number === part.scene)!,
      lineId: part.lineId,
      narration: part.narration,
    }))
    title = found.titles[0]
    overlay = found.caption
  }

  const scenes: FilmScene[] = parts.map(({ scene, lineId, narration }) => {
    const clip = voice.clips.find((c) => c.id === lineId)
    if (!clip) throw new Error(`сцена ${scene.number}: в озвучке нет реплики ${lineId}`)
    // Раскадровка главнее описания; картинка ссылается на файл в public-папке рендера. Картинка фоном — не бит, а
    // подложка сцены; если кроме неё записей нет, кадр поверх выводится из описания, как без раскадровки.
    const beats = (sceneArt(art, scene.number) ?? deriveArt(scene.illustration)).map((beat): Art => {
      if (beat.kind !== 'image') return beat
      const { depth, ...rest } = beat
      return { ...rest, file: `${ART_PUBLIC_DIR}/${beat.file}`, ...(depth === undefined ? {} : { depth: `${ART_PUBLIC_DIR}/${depth}` }) }
    })
    const back = beats.find((b) => b.kind === 'image' && b.placement === 'background')
    const front = beats.filter((b) => b !== back)
    return {
      number: scene.number,
      title: scene.title,
      illustration: scene.illustration,
      art: back !== undefined && front.length === 0 ? deriveArt(scene.illustration) : front,
      ...(back?.kind === 'image' ? { backdrop: { file: back.file, ...(back.depth === undefined ? {} : { depth: back.depth }) } } : {}),
      code: scene.code,
      audio: clip.file,
      // Сцена длится, пока звучит голос, плюс пауза — вверх до целого кадра, чтобы звук не обрезался. Кирпич «вопрос»
      // просит ещё паузу на ответ и время показать ответ: голос молчит, а зритель думает.
      durationInFrames: Math.ceil((clip.seconds + brickHoldSeconds(sceneBricks(scene.code)) + profile.pauseSeconds) * profile.fps),
      // Субтитры покрывают только голос: на паузе экран без подписи.
      captions: splitCaptions(
        narration,
        Math.ceil(clip.seconds * profile.fps),
        profile.captionWords,
        clip.words ? { words: clip.words, fps: profile.fps } : undefined,
      ),
    }
  })

  const props = { lessonId: manifest.id, title, language: manifest.language, labels, overlay, profile, scenes }
  // Площадка не примет длинный ролик — узнаём об этом до рендера, а не обрезаем молча.
  const seconds = filmFrames(props) / profile.fps
  if (profile.maxSeconds !== null && seconds > profile.maxSeconds) {
    throw new Error(`фильм длится ${seconds.toFixed(1)} с, а профиль «${profile.id}» допускает не больше ${profile.maxSeconds} с`)
  }
  return props
}
