// Слушаем несколько адресов сразу: 127.0.0.1 и адрес тейлнета. Адрес, который не поднялся (тейлнет выключен),
// пропускаем с сообщением — сервер всё равно должен работать на остальных.
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { FastifyInstance } from 'fastify'

export async function listenAll(app: FastifyInstance, hosts: string[], port: number, log: (s: string) => void = console.warn): Promise<Server[]> {
  await app.ready()
  const servers: Server[] = []
  for (const host of hosts) {
    // app.routing — обработчик запросов Fastify; одно приложение можно повесить на несколько сокетов.
    const server = createServer(app.routing)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen({ host, port }, () => resolve())
      })
      servers.push(server)
    } catch (e) {
      log(`адрес ${host} не поднялся, пропускаю: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return servers
}
