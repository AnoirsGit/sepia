// MCP-сервер sepia на stdio (шаг 7, docs/steps/07-mcp.md). Хост (Claude Code) запускает этот файл подпроцессом и говорит
// с ним строками JSON через stdin и stdout. Поэтому в stdout не пишет никто, кроме протокола: журнал — в stderr.
// Сам процесс в базу не ходит и ComfyUI не знает: только HTTP API sepia по адресу SEPIA_URL.
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { buildMcp } from './mcp.ts'

const log = (m: string) => process.stderr.write(`${m}\n`)
// Адрес — из окружения: stdio-клиент передаёт подпроцессу только безопасный набор переменных (HOME, PATH, …),
// остальное хост задаёт явно (`--env` у `claude mcp add`). Без переменной — сервер на этом ПК.
const base = process.env.SEPIA_URL ?? 'http://127.0.0.1:8801'

// serveStdio сам выбирает эпоху протокола по первому сообщению: `server/discover` (2026-07-28) или старое `initialize`.
serveStdio(() => buildMcp({ base, ui: process.env.SEPIA_UI_URL, log }), { onerror: (e) => log(`[sepia-mcp] ${e.message}`) })
