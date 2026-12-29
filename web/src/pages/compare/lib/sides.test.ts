import { describe, expect, it } from 'vitest'
import { fileKind, placeFiles } from './sides'

const png = { name: 'a.png', type: 'image/png' }, mp4 = { name: 'b.mp4', type: '' }, txt = { name: 'c.txt', type: 'text/plain' }
const none = { a: null, b: null }

describe('placeFiles', () => {
  it('один файл — в свободную сторону, а брошенный на сторону — в неё', () => {
    expect(placeFiles([png], none)).toEqual({ a: 0 })
    expect(placeFiles([png], { a: 'image', b: null })).toEqual({ b: 0 })
    expect(placeFiles([png], none, 'b')).toEqual({ b: 0 })
  })
  it('два сразу — обе стороны, даже если бросили на одну; лишнее (текст) пропускаем', () => {
    expect(placeFiles([txt, png, png], none, 'b')).toEqual({ a: 1, b: 2 })
  })
  it('обе заняты, а сторону не назвали — меняем «После»', () => expect(placeFiles([png], { a: 'image', b: 'image' })).toEqual({ b: 0 }))
  it('картинку с роликом не сравнить, непонятный файл не взять — словами', () => {
    expect(placeFiles([png, mp4], none)).toEqual({ error: expect.stringContaining('одного вида') })
    expect(placeFiles([mp4], { a: 'image', b: null })).toEqual({ error: expect.stringContaining('одного вида') })
    expect(placeFiles([mp4], { a: 'image', b: null }, 'a')).toEqual({ a: 0 }) // вторая сторона пуста — мешать нечему
    expect(placeFiles([txt], none)).toEqual({ error: expect.stringContaining('png, jpg, webp') })
  })
})

it('вид файла — по типу, а если его нет, по расширению', () => {
  expect([png, mp4, txt].map(fileKind)).toEqual(['image', 'video', null])
})
