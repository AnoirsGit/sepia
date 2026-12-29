import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/shared/api'
import { usePipelines } from './store'

afterEach(() => { vi.restoreAllMocks(); usePipelines.setState({ pipelines: [], loaded: false, error: null }) })

describe('загрузка пайплайнов', () => {
  it('сервер не ответил — это не «загружено»: следующая просьба спрашивает снова и убирает ошибку', async () => {
    const call = vi.spyOn(api, 'listPipelines').mockRejectedValueOnce(new Error('нет связи')).mockResolvedValue([])
    await usePipelines.getState().load()
    expect(usePipelines.getState()).toMatchObject({ loaded: false, error: 'нет связи' })
    await usePipelines.getState().load()
    expect(usePipelines.getState()).toMatchObject({ loaded: true, error: null })
    await usePipelines.getState().load()
    expect(call).toHaveBeenCalledTimes(2)
  })
  it('просят сразу несколько экранов — запрос один', async () => {
    const call = vi.spyOn(api, 'listPipelines').mockResolvedValue([])
    await Promise.all([usePipelines.getState().load(), usePipelines.getState().load()])
    expect(call).toHaveBeenCalledTimes(1)
  })
})
