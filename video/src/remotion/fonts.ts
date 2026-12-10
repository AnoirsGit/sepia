// Шрифты ролика — из папки video/fonts/, а не из системы: иначе кадр зависит от машины, на которой рендерят
// (на одной sans-serif — Noto, на другой — DejaVu, и строки переносятся по-разному). Почему именно эти — docs/video-pipeline.md.
// Сборщик Remotion кладёт файл в бандл и отдаёт ссылку; браузер грузит его через FontFace.
import { useEffect, useState } from 'react'
import { cancelRender, continueRender, delayRender } from 'remotion'
import sansUrl from '../../fonts/AdwaitaSans-Regular.ttf'
import monoUrl from '../../fonts/NotoSansMono-Regular.ttf'
import monoBoldUrl from '../../fonts/NotoSansMono-Bold.ttf'

const faces = [
  // Переменный шрифт: одно имя и диапазон весов — 400, 650, 800 в кирпичах берутся из одного файла.
  new FontFace('Sepia Sans', `url(${sansUrl})`, { weight: '100 900' }),
  new FontFace('Sepia Mono', `url(${monoUrl})`, { weight: '400' }),
  new FontFace('Sepia Mono', `url(${monoBoldUrl})`, { weight: '700 900' }),
]

let loaded = false
// Грузим один раз на вкладку браузера: Remotion снимает кадры в той же вкладке, второй кадр шрифты уже не ждёт.
const loading = Promise.all(
  faces.map(async (face) => {
    await face.load()
    document.fonts.add(face)
  }),
).then(() => {
  loaded = true
})

/**
 * true, когда шрифты в браузере. До этого кадр не рисуем: кирпичи и код меряют текст (useLayoutEffect) и подбирают
 * кегль, а мерка по запасному шрифту дала бы другой перенос. delayRender держит снимок кадра, пока шрифт не пришёл;
 * не загрузился — рендер падает с причиной, а не тихо выходит с чужим шрифтом.
 */
export function useFonts(): boolean {
  const [ready, setReady] = useState(loaded)
  const [handle] = useState(() => (loaded ? null : delayRender('шрифты ролика из video/fonts')))
  useEffect(() => {
    if (handle === null) return
    loading.then(
      () => {
        setReady(true)
        continueRender(handle)
      },
      (error: unknown) => cancelRender(error),
    )
  }, [handle])
  return ready
}
