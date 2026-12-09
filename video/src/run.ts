// Настоящий запуск внешней программы: Python с моделью, ffmpeg для склейки и Remotion для рендера.
// Один на всех, в своём файле: тесты подменяют его записью «что было бы запущено».
// Аргументы — массивом и без оболочки: пробелы, кириллица и кавычки в путях доходят до программы как есть.
import { spawn } from 'node:child_process'
import type { RunCommand } from './contract.ts'

export const spawnRun: RunCommand = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    // stdio: 'inherit' — человек видит прогресс модели, рендера и ошибки ffmpeg прямо в своём терминале.
    const child = spawn(command, args, { cwd, stdio: 'inherit' })
    // 'error' приходит, когда программа не запустилась вовсе (нет такого файла), а не когда она упала.
    child.on('error', (error) => reject(new Error(`${command} не запустился: ${error.message}`)))
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} вышел с кодом ${code}`))))
  })
