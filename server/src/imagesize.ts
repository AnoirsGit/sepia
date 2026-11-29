// Размер картинки по заголовку файла: PNG, JPEG, WebP. Без библиотек: нам нужны только ширина и высота,
// а они лежат в первых байтах. Не смогли прочитать — null, а не ошибка: размер нужен экрану, не загрузке.

export interface Size {
  width: number
  height: number
}

const be16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!
const be32 = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0
const le16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)
const le24 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)
const le32 = (b: Uint8Array, i: number) => (le24(b, i) | (b[i + 3]! << 24)) >>> 0
const text = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n))

/** PNG: 8 байт подписи, потом блок IHDR; ширина и высота — по 4 байта подряд с 16-го. */
function png(b: Uint8Array): Size | null {
  if (b.length < 24 || b[0] !== 0x89 || text(b, 1, 3) !== 'PNG' || text(b, 12, 4) !== 'IHDR') return null
  return { width: be32(b, 16), height: be32(b, 20) }
}

/** JPEG: идём по блокам (FF, маркер, длина); размер лежит в блоке «начало кадра» (SOF). */
function jpeg(b: Uint8Array): Size | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]!
    if (marker === 0xff) { i++; continue } // добивка
    // SOF0..SOF15, кроме C4 (таблица Хаффмана), C8 (резерв) и CC (арифметическое кодирование)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: be16(b, i + 5), width: be16(b, i + 7) }
    }
    i += 2 + be16(b, i + 2) // перескочить блок целиком
  }
  return null
}

/** WebP: контейнер RIFF; внутри один из трёх видов — «VP8 » (с потерями), «VP8L» (без потерь), «VP8X» (расширенный). */
function webp(b: Uint8Array): Size | null {
  if (b.length < 25 || text(b, 0, 4) !== 'RIFF' || text(b, 8, 4) !== 'WEBP') return null
  const kind = text(b, 12, 4)
  if (kind === 'VP8X' && b.length >= 30) return { width: 1 + le24(b, 24), height: 1 + le24(b, 27) }
  if (kind === 'VP8L' && b[20] === 0x2f) {
    const bits = le32(b, 21) // 14 бит ширины, 14 бит высоты, оба на единицу меньше
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (kind === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff }
  }
  return null
}

export function imageSize(bytes: Uint8Array): Size | null {
  try {
    const s = png(bytes) ?? jpeg(bytes) ?? webp(bytes)
    return s && s.width > 0 && s.height > 0 ? s : null
  } catch {
    return null
  }
}
