// Служебные подписи в кадре по языкам. Новый язык ролика — новая строка здесь; нет строки — план фильма откажет,
// чтобы в ролик на чужом языке не попала русская подпись.
import type { FrameLabels } from '../contract.ts'

export const LABELS: Record<string, FrameLabels> = {
  ru: { illustration: 'Иллюстрация — черновик', scene: 'Сцена', output: 'вывод' },
}
