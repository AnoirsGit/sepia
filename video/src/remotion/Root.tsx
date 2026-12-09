// Единственная композиция `Film` на оба формата: размер кадра, частоту и длину она берёт из свойств,
// поэтому ролик 16:9 и рилс 9:16 — одна и та же композиция с разными файлами --props.
import { Composition } from 'remotion'
import type { CalculateMetadataFunction } from 'remotion'
import type { FilmProps } from '../contract.ts'
import { filmFrames } from '../film/plan.ts'
import { Film } from './Film.tsx'

// Маленький выдуманный образец, чтобы Studio открывалась без файлов. Звука нет (`audio: null`):
// у Studio без флагов нет папки озвучки, и ссылка на WAV вела бы в пустоту.
const sample: FilmProps = {
  lessonId: 'sample/sample',
  title: 'Образец: как устроен кадр',
  language: 'ru',
  labels: { scene: 'Сцена', output: 'вывод', summary: 'Итог', quiz: 'Проверь себя' },
  overlay: null,
  profile: {
    id: 'youtube-16x9',
    title: 'YouTube, ролик 16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    maxSeconds: null,
    safe: { top: 54, right: 96, bottom: 54, left: 96 },
    pauseSeconds: 0.4,
    captionWords: 12,
    note: 'образец для Studio',
  },
  scenes: [
    {
      number: 1,
      title: 'Сцена-образец',
      illustration: 'Схема: `код` → `проверка` → `ролик`. Строка `print("привет")` в коде подсвечена.',
      art: [{ kind: 'flow', nodes: [{ text: '`код`' }, { text: '`проверка`' }, { text: '`ролик`', tone: 'ok' }] }],
      code: [{ lang: 'python', text: '# образец\nprint("привет")' }],
      audio: null,
      durationInFrames: 90,
      captions: [
        { text: 'Это субтитры:', from: 0, to: 30 },
        { text: 'они всегда внизу кадра.', from: 30, to: 75 },
      ],
    },
  ],
}

const calculateMetadata: CalculateMetadataFunction<FilmProps> = ({ props }) => ({
  durationInFrames: filmFrames(props),
  width: props.profile.width,
  height: props.profile.height,
  fps: props.profile.fps,
})

export function Root() {
  // Числа здесь — только запасные: calculateMetadata заменяет их значениями из свойств.
  return (
    <Composition
      id="Film"
      component={Film}
      durationInFrames={90}
      fps={30}
      width={1920}
      height={1080}
      defaultProps={sample}
      calculateMetadata={calculateMetadata}
    />
  )
}
