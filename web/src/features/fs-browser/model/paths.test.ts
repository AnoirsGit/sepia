import { describe, expect, it } from 'vitest'
import type { Upload } from '@contract'
import { crumbs, formatFree, fsItemName, joinPath, mergePicked, parentPath, parseFsItem, placeText, saveWhere, uploadOfFile, writablePlaces } from './paths'

const roots = [
  { id: 'outputs', label: 'Результаты sepia', mode: 'rw' as const },
  { id: 'photos', label: 'Фото', mode: 'ro' as const },
]

describe('пути проводника', () => {
  it('склейка и родитель', () => {
    expect(joinPath('', 'a')).toBe('a')
    expect(joinPath('a/b', 'c.png')).toBe('a/b/c.png')
    expect(parentPath('a/b/c')).toBe('a/b')
    expect(parentPath('a')).toBe('')
    expect(parentPath('')).toBe('')
  })
  it('хлебные крошки: у каждой полный путь до неё', () => {
    expect(crumbs('')).toEqual([])
    expect(crumbs('клиент/баннеры')).toEqual([{ name: 'клиент', path: 'клиент' }, { name: 'баннеры', path: 'клиент/баннеры' }])
  })
  it('вход fs: собирается и разбирается; чужое не разбирается', () => {
    expect(fsItemName('photos', 'Лето/a.jpg')).toBe('fs:photos/Лето/a.jpg')
    expect(parseFsItem('fs:photos/Лето/a.jpg')).toEqual({ root: 'photos', path: 'Лето/a.jpg' })
    expect(parseFsItem('fs:photos')).toBeNull()
    expect(parseFsItem('fs:/x')).toBeNull()
    expect(parseFsItem('cat.png')).toBeNull()
  })
  it('свободное место: ТБ, ГБ, МБ; нет данных — пусто', () => {
    expect(formatFree(186_000_000_000)).toBe('свободно 186 ГБ')
    expect(formatFree(1_500_000_000_000)).toBe('свободно 1,5 ТБ')
    expect(formatFree(40_000_000)).toBe('свободно 40 МБ')
    expect(formatFree(null)).toBe('')
  })
  it('подпись места: корень по подписи, неизвестный корень — по id', () => {
    expect(placeText(roots, 'outputs', '')).toBe('Результаты sepia')
    expect(placeText(roots, 'outputs', 'клиент/баннеры')).toBe('Результаты sepia / клиент / баннеры')
    expect(placeText(roots, 'gone', 'x')).toBe('gone / x')
    expect(saveWhere(roots, { dir: ' тесты ' })).toBe('Результаты sepia / тесты')
  })
  it('только для записи: ro-корни отсеиваются', () => {
    expect(writablePlaces(roots, [{ root: 'outputs' }, { root: 'photos' }, { root: 'нет' }])).toEqual([{ root: 'outputs' }])
  })
})

describe('выбор файлов с ПК', () => {
  const thumb = (r: string, p: string) => `/api/fs/thumb?root=${r}&path=${p}`
  it('файл → «загрузка» с именем fs: и превью с сервера', () => {
    const u = uploadOfFile('photos', 'Лето', { name: 'a.jpg', kind: 'image', size: 10 }, thumb)
    expect(u).toMatchObject({ name: 'fs:photos/Лето/a.jpg', original: 'a.jpg', bytes: 10, kind: 'image', thumb: '/api/fs/thumb?root=photos&path=Лето/a.jpg' })
  })
  const up = (n: string): Upload => ({ name: n, original: n, bytes: 1, url: '', kind: 'image', width: null, height: null, seconds: null })
  it('повтор не плодится, порядок прежний', () => {
    const r = mergePicked([up('a'), up('b')], [up('b'), up('c'), up('c')])
    expect(r.list.map((u) => u.name)).toEqual(['a', 'b', 'c'])
    expect(r.added).toBe(1)
  })
  it('сверх лимита — отказ, список не меняется', () => {
    const r = mergePicked([up('a')], [up('b'), up('c')], 2)
    expect(r.over).toBe(true)
    expect(r.list.map((u) => u.name)).toEqual(['a'])
  })
})
