import { describe, expect, it } from 'vitest'
import type { Pipeline, Task } from '@contract'
import { ABOUT, sectionOf, sectionsOf, taskPath } from './about'
import { TASKS } from '@contract'

const task = (id: Task['id'], media: 'image' | 'video' | null, pipelineId = 'p'): Task => ({
  id, label: id, models: [{ id: 'm', label: 'm', hint: '', source: 'manifest', media, target: { pipelineId, params: {} }, toggles: [] }],
})
const pipe = (id: string, kind: Pipeline['kind']) => ({ id, kind }) as Pipeline

describe('разделы меню', () => {
  it('раздел — по входу, а без файла — по тому, что получится', () => {
    expect(sectionOf(task('upscale', 'image'), [])).toBe('image')
    expect(sectionOf(task('upscale-video', 'video'), [])).toBe('video')
    expect(sectionOf(task('film', null), [pipe('p', 'video')])).toBe('video')
    expect(sectionOf(task('other', 'image'), [])).toBe('other')
  })
  it('пустых разделов нет, порядок задач сохраняется', () => {
    const s = sectionsOf([task('upscale', 'image'), task('faces', 'image')], [])
    expect(s.map((x) => x.id)).toEqual(['image'])
    expect(s[0]!.tasks.map((t) => t.id)).toEqual(['upscale', 'faces'])
  })
  it('у каждой задачи есть глагол и фраза', () => {
    for (const id of TASKS) expect(ABOUT[id].verb && ABOUT[id].phrase).toBeTruthy()
  })
})

describe('taskPath', () => {
  it('задача, модель и файл — в адресе', () => {
    expect(taskPath('restyle')).toBe('/?task=restyle')
    const q = new URLSearchParams(taskPath('upscale', { model: '4x.pth', file: { root: 'outputs', path: 'а б/c.png', kind: 'image' } }).slice(2))
    expect(Object.fromEntries(q)).toEqual({ task: 'upscale', model: '4x.pth', pc: 'outputs/а б/c.png', kind: 'image' })
  })
  it('несколько файлов — каждый своим `pc`, вид один на всех', () => {
    const q = new URLSearchParams(taskPath('upscale', { files: [{ root: 'outputs', path: 'a.png', kind: 'image' }, { root: 'comfy', path: 'б/c.png', kind: 'image' }] }).slice(2))
    expect(q.getAll('pc')).toEqual(['outputs/a.png', 'comfy/б/c.png'])
    expect(q.get('kind')).toBe('image')
  })
})
