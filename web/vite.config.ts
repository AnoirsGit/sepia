/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@contract': here('../shared/types.ts'),
      // Каталог «задача × модель» — чистые функции, общие с сервером (GET /tasks) и агентом (шаг 7).
      '@tasks': here('../shared/tasks.ts'),
      '@pipelines': here('../pipelines'),
      '@': here('./src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    // Типы и описания пайплайнов лежат вне web/ — без этого Vite не отдаст их в dev.
    fs: { allow: [here('..')] },
    proxy: {
      // Фронт зовёт /api/…, сервер слушает без префикса. xfwd — сказать серверу, что запрос пришёл через прокси: иначе с
      // `--host` чужой компьютер в сети сошёл бы для него за программу этого ПК (команды клиента, шаг 9д).
      '/api': { // Куда проксировать /api: по умолчанию сервер на 8801, для проверок можно поменять.
      target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8801', changeOrigin: true, xfwd: true, rewrite: (p) => p.replace(/^\/api/, '') },
    },
  },
  test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
})
