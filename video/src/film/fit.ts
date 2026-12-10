// Масштаб «уместить в коробку»: чистый расчёт для Art.tsx и схемы, чтобы его проверял тест без браузера.
// Файл попадает в сборку для браузера: импортов `node:` здесь нет.

/**
 * Во сколько раз увеличить или уменьшить содержимое `innerW × innerH`, чтобы оно встало в коробку `boxW × boxH`
 * с полем `margin` с каждой стороны и не выросло больше `maxUp`. Округление — только вниз: лишняя тысячная в
 * большую сторону на 1700 px — это два пикселя за краем.
 */
export function fitScale(boxW: number, boxH: number, innerW: number, innerH: number, margin: number, maxUp: number): number {
  if (innerW <= 0 || innerH <= 0) return 1
  const k = Math.min(maxUp, (boxW - 2 * margin) / innerW, (boxH - 2 * margin) / innerH)
  return Math.max(0.01, Math.floor(k * 1000) / 1000)
}
