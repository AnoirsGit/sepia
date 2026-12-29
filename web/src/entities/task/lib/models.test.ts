import { describe, expect, it } from 'vitest'
import { modelFile, modelTitle } from './models'

describe('имя модели', () => {
  it('знакомый файл — тем же именем, что под картинками, рядом сам файл', () => {
    const m = { id: '4x-UltraSharp.pth', label: '4x-UltraSharp', source: 'disk' as const }
    expect(modelTitle(m)).toBe('×4, резкий')
    expect(modelFile(m)).toBe('4x-UltraSharp')
  })
  it('незнакомый файл остаётся именем файла', () => {
    const m = { id: '8x_My_Model.pth', label: '8x My Model', source: 'disk' as const }
    expect(modelTitle(m)).toBe('8x My Model')
    expect(modelFile(m)).toBeNull()
  })
  it('модель из описания пайплайна называется как в описании', () => {
    const m = { id: 'krea2-pn', label: 'Krea 2 · PN', source: 'manifest' as const }
    expect(modelTitle(m)).toBe('Krea 2 · PN')
    expect(modelFile(m)).toBeNull()
  })
})
