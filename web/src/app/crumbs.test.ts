import { describe, expect, it } from 'vitest'
import { crumbsOf } from './crumbs'

const title = (id: string) => (id === '7' ? 'Апскейл · cafe.png' : null)

describe('crumbsOf', () => {
  it('разделы — одним звеном', () => {
    expect(crumbsOf('/', title)).toEqual([{ label: 'Создать' }])
    expect(crumbsOf('/journal', title)).toEqual([{ label: 'Журнал' }])
  })
  it('прогон — с названием из ленты, а если его там нет — просто «Прогон»', () => {
    expect(crumbsOf('/runs/7', title)).toEqual([{ label: 'Работы', to: '/works' }, { label: 'Апскейл · cafe.png' }])
    expect(crumbsOf('/runs/8', title).at(-1)).toEqual({ label: 'Прогон' })
  })
  it('сравнение прогона ведёт назад к прогону', () => {
    expect(crumbsOf('/runs/7/compare', title)[1]).toEqual({ label: 'Апскейл · cafe.png', to: '/runs/7' })
  })
  it('форма и каталог — сами по себе: раздел «Ещё» — это меню, а не страница', () => {
    expect(crumbsOf('/new', title)).toEqual([{ label: 'Подробная форма' }])
    expect(crumbsOf('/pipelines', title)).toEqual([{ label: 'Пайплайны' }])
  })
  it('все результаты файла — часть «Работ»: туда же ведёт и кнопка на телефоне', () => {
    expect(crumbsOf('/compare/file/a.png', title)[0]).toEqual({ label: 'Работы', to: '/works' })
  })
  it('незнакомый адрес не выдаёт себя за раздел', () => expect(crumbsOf('/zzz', title)).toEqual([{ label: 'Нет такой страницы' }]))
})
