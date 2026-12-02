// Вход для ComfyUI, который живёт на этом же компьютере: файл кладётся в его input/sepia жёсткой ссылкой, а не
// загрузкой по HTTP. Почему (03.12): ролик больше 100 МБ упал на «--max-upload-size» ComfyUI, запущенного владельцем
// без этого флага; а гнать гигабайты через сеть на тот же диск незачем. Ссылка — мгновенно и без лишнего места;
// другой диск или запрет ссылок — копия. ComfyUI входы не меняет, так что общий с оригиналом файл ему не навредит.
import { copyFile, link, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** Положить `src` в `<inputDir>/sepia/<name>`; занятое имя заменяется (повтор шага). Возвращает имя для ноды загрузки. */
export async function placeLocal(inputDir: string, src: string, name: string): Promise<string> {
  const dir = join(inputDir, 'sepia')
  await mkdir(dir, { recursive: true })
  const safe = name.replace(/[/\\\0]/g, '_')
  const dest = join(dir, safe)
  await rm(dest, { force: true }) // повтор шага: тот же номер прогона и шага — то же имя
  try {
    await link(src, dest)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EMLINK' || code === 'ENOTSUP') await copyFile(src, dest)
    else throw e
  }
  return `sepia/${safe}`
}
