import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpApi } from './http'

const answer = (body: BodyInit | null, status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })))
afterEach(() => { vi.unstubAllGlobals() })

describe('клиент сервера', () => {
  it('204 без тела — удача, а не ошибка разбора: звезда, «Убрать», удаление места', async () => {
    answer(null, 204)
    const api = createHttpApi()
    await expect(api.starStep('r', 1, true)).resolves.toBeUndefined()
    await expect(api.hideRun('r')).resolves.toBeUndefined()
    await expect(api.deletePlace('p')).resolves.toBeUndefined()
  })
  it('отказ — словами сервера', async () => {
    answer(JSON.stringify({ error: 'not_found', message: 'Нет прогона «r».' }), 404)
    await expect(createHttpApi().hideRun('r')).rejects.toMatchObject({ error: 'not_found', message: 'Нет прогона «r».' })
  })
  it('отказ без тела — хотя бы кодом', async () => {
    answer('<html>', 502)
    await expect(createHttpApi().listRuns()).rejects.toMatchObject({ error: 'http_502', message: 'Сервер ответил 502.' })
  })
})
