import { useEffect, useState } from 'react'
import type { PipelineNodes } from '@contract'
import { api, errorText } from '@/shared/api'

/** Входы графа пайплайна по смыслу; `all` — ещё и остальные. Пока грузится — `data: null`. */
export function useNodes(pipelineId: string, all: boolean, enabled: boolean): { data: PipelineNodes | null; error: string | null } {
  const [state, setState] = useState<{ key: string; data: PipelineNodes | null; error: string | null }>({ key: '', data: null, error: null })
  const key = `${pipelineId}:${all}`
  useEffect(() => {
    if (!enabled) return
    let live = true
    api.getNodes(pipelineId, all).then((data) => live && setState({ key, data, error: null }), (e) => live && setState({ key, data: null, error: errorText(e) }))
    return () => { live = false }
  }, [pipelineId, all, enabled, key])
  return state.key === key ? { data: state.data, error: state.error } : { data: null, error: null }
}
