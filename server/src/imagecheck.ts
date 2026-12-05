// Целость картинки до постановки в очередь (шаг 6б). ComfyUI принимает обрезанный PNG и PNG с битой контрольной суммой
// и честно «считает» его: шаг `succeeded`, а нарисована треть кадра (05.12). Доля выполненных такого не видит, поэтому
// файл проверяется целиком ДО очереди. Возвращаем причину по-русски или null, если файл цел.
// Видео не проверяем: целость контейнера без декодера не установить (индекс moov может лежать в конце, кадры — где угодно),
// а ffprobe при загрузке уже читает заголовок; полная проверка потребовала бы раскодировать весь ролик.
import { open } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

/** Источник байт с произвольным доступом: и буфер в памяти, и файл на диске (большой PNG в память не читаем). */
interface Src {
  size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

const be32 = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0
const le32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n))
const BLOCK = 1 << 20

/** PNG: подпись, затем блоки «длина, тип, данные, CRC32 типа и данных». Последний — IEND. После IEND хвост допускаем: сам ComfyUI его не читает. */
async function png(src: Src): Promise<string | null> {
  let pos = 8
  let first = true
  for (;;) {
    if (pos + 12 > src.size) return 'PNG оборван: нет блока IEND'
    const head = await src.read(pos, 8)
    const len = be32(head, 0)
    const type = ascii(head, 4, 4)
    if (first && type !== 'IHDR') return 'PNG начинается не с блока IHDR'
    first = false
    if (pos + 12 + len > src.size) return `PNG оборван посреди блока ${type}`
    // CRC считаем кусками: zlib.crc32(данные, прошлое значение) продолжает сумму, блок в 100 МБ целиком не нужен.
    let crc = crc32(head.subarray(4, 8))
    for (let off = 0; off < len; off += BLOCK) crc = crc32(await src.read(pos + 8 + off, Math.min(BLOCK, len - off)), crc)
    if (crc !== be32(await src.read(pos + 8 + len, 4), 0)) return `у блока ${type} не сходится контрольная сумма`
    if (type === 'IEND') return null
    pos += 12 + len
  }
}

/** Ближайший маркер (FF, байт не 00, не RSTn и не добивка FF) начиная с `from`: так выглядит конец сжатых данных. -1 — не нашли. */
async function nextMarker(src: Src, from: number): Promise<number> {
  for (let off = from; off < src.size - 1; off += BLOCK) {
    const buf = await src.read(off, Math.min(BLOCK + 1, src.size - off)) // +1: маркер на стыке блоков не потеряется
    for (let k = buf.indexOf(0xff); k !== -1 && k < buf.length - 1; k = buf.indexOf(0xff, k + 1)) {
      const m = buf[k + 1]!
      if (m !== 0x00 && m !== 0xff && !(m >= 0xd0 && m <= 0xd7)) return off + k
    }
  }
  return -1
}

/**
 * JPEG: FFD8 в начале и конечный маркер FFD9. Просто искать FFD9 в хвосте нельзя: в EXIF лежит свой уменьшенный JPEG
 * со своим FFD9, и файл, обрезанный посередине, «нашёл» бы его. Поэтому идём по блокам, как настоящий разбор: перескакиваем
 * сегменты по длине, внутри сжатых данных ищем следующий маркер. Добрались до FFD9 — файл цел. Байты ПОСЛЕ FFD9 допускаем:
 * камеры и телефоны дописывают туда MPF-превью и подписи, а картинка уже полна.
 */
async function jpeg(src: Src): Promise<string | null> {
  const soi = await src.read(0, 2)
  if (soi[0] !== 0xff || soi[1] !== 0xd8) return 'JPEG начинается не с FFD8'
  let i = 2
  for (;;) {
    if (i + 2 > src.size) return 'JPEG оборван: нет конечного маркера FFD9'
    const h = await src.read(i, 2)
    if (h[0] !== 0xff) return 'JPEG повреждён: на месте маркера другие байты'
    const m = h[1]!
    if (m === 0xff) { i++; continue } // добивка
    if (m === 0xd9) return null
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue } // маркеры без длины
    if (i + 4 > src.size) return 'JPEG оборван посреди заголовка блока'
    const len = (await src.read(i + 2, 2)).reduce((a, b) => (a << 8) | b, 0)
    if (len < 2 || i + 2 + len > src.size) return 'JPEG оборван посреди блока'
    i += 2 + len
    if (m === 0xda) { // сжатые данные идут до следующего маркера
      i = await nextMarker(src, i)
      if (i === -1) return 'JPEG оборван посреди данных: нет конечного маркера FFD9'
    }
  }
}

/** WebP: RIFF, размер в заголовке (+8) обязан совпасть с размером файла: обрезанный файл короче, дописанный длиннее. */
async function webp(src: Src): Promise<string | null> {
  if (src.size < 12) return 'WebP короче своего заголовка'
  const h = await src.read(0, 12)
  if (ascii(h, 0, 4) !== 'RIFF' || ascii(h, 8, 4) !== 'WEBP') return 'WebP начинается не с RIFF…WEBP'
  const declared = le32(h, 4) + 8
  if (declared !== src.size) return `WebP: по заголовку ${declared} байт, а в файле ${src.size}`
  return null
}

async function check(src: Src): Promise<string | null> {
  if (src.size < 12) return 'файл короче заголовка картинки'
  const sig = await src.read(0, 8)
  if (sig[0] === 0x89 && ascii(sig, 1, 3) === 'PNG') {
    if (ascii(sig, 4, 4) !== '\r\n\x1a\n') return 'у PNG испорчена подпись'
    return png(src)
  }
  if (sig[0] === 0xff && sig[1] === 0xd8) return jpeg(src)
  if (ascii(sig, 0, 4) === 'RIFF') return webp(src)
  return 'не похоже на png, jpg или webp'
}

/** Проверить картинку в памяти. null — цела; иначе причина. */
export const checkImageBytes = (bytes: Uint8Array): Promise<string | null> =>
  check({ size: bytes.length, read: async (o, n) => bytes.subarray(o, o + n) })

// Проверка большого файла стоит чтения всего файла, а /quote и /runs зовут её на каждый вход. Помним итог до смены размера
// или времени правки; «битый» тоже помним — тот же файл не станет целым сам.
const memo = new Map<string, string | null>()

/** Проверить картинку на диске, не читая её в память целиком. */
export async function checkImageFile(path: string, size: number, mtimeMs: number): Promise<string | null> {
  const key = `${path}\0${size}\0${Math.floor(mtimeMs)}`
  if (memo.has(key)) return memo.get(key)!
  const fh = await open(path, 'r')
  try {
    const reason = await check({
      size,
      read: async (o, n) => {
        const buf = Buffer.alloc(Math.min(n, Math.max(0, size - o)))
        const { bytesRead } = await fh.read(buf, 0, buf.length, o)
        return buf.subarray(0, bytesRead)
      },
    })
    if (memo.size > 5000) memo.clear()
    memo.set(key, reason)
    return reason
  } finally {
    await fh.close()
  }
}

export const brokenMessage = (reason: string) => `файл обрезан или повреждён: ${reason}`
