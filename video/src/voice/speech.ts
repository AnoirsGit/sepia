// Где лежит скрипт проверки и выравнивания: один на оба шага, окружение Python у них общее.
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const VIDEO_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const SPEECH_SCRIPT = join(VIDEO_DIR, 'tools', 'speech_check.py')
