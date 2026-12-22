import { expect, test } from 'bun:test'
import type { Visible } from '../domain'
import { results } from '../flow-fixture'
import { normalize } from '../market/provider'
import { comparePair } from './pair'

const spec = {userWant:'Ноутбук', queries:['ноутбук'], compareBy:['CPU','RAM','SSD']}
const [a, b] = results(2).cards
const first: Visible = {...a!, number:4, title:'Ноутбук', price:15800, priceKgs:999,
  desc:'HP EliteBook 840 G5\nОЗУ: 8 ГБ\nSSD: 128 ГБ\nБез зарядки.'}
const second: Visible = {...b!, number:21, title:'Ноутбук', price:18000, currency:'сом',
  desc:'Lenovo ThinkPad T480\nПроцессор: Intel Core i5-8350U\nОЗУ: 16 ГБ\nSSD: 512 ГБ'}

test('price and specs follow the chosen numbers, not rank or converted prices', () => {
  const html = comparePair(second, first, spec).html
  expect(html).toContain('21. 18 000 сом</b> (+2 200)')
  expect(html).toContain('С оговорками')
  expect(html).toContain(`href="${second.url}">Lenovo ThinkPad T480</a>`)
  expect(html).toContain('4. 15 800 сом')
  expect(html).toContain(`href="${first.url}">HP EliteBook 840 G5</a>`)
  expect(html.indexOf('Без зарядки.')).toBeGreaterThan(html.indexOf('HP EliteBook'))
  const [expensive, cheaper] = html.split('<b>4. ')
  expect(expensive).toContain('ОЗУ: <b>16 ГБ</b> · SSD: <b>512 ГБ</b>')
  expect(expensive).toContain('Процессор: Intel Core i5-8350U')
  expect(cheaper).toContain('ОЗУ: <b>8 ГБ</b> · SSD: <b>128 ГБ</b>')
  expect(cheaper).not.toMatch(/Процессор|С оговорками|\(\+/)
  expect(html).not.toContain('999')
})

test('same values are separate from differences even without an agent comparison plan', () => {
  const other = {...second, price:first.price, params:{RAM:'8 ГБ'}}
  const html = comparePair(first, other, {...spec, compareBy:undefined}).html
  expect(html).not.toContain('(+')
  expect(html).toContain('Оба:</b> ОЗУ: 8 ГБ')
  expect(html.match(/ОЗУ:/g)).toHaveLength(1)
  expect(html).toContain('SSD: <b>128 ГБ</b>')
  expect(html).toContain('SSD: <b>512 ГБ</b>')
  expect(html).not.toContain('16 ГБ')
})

test('do not subtract unknown, negotiable, cross-currency or unconfirmed rental amounts', () => {
  for (const patch of [{currency:'USD'}, {price:null}, {price:0}, {currency:null}, {priceType:'negotiable'},
    {budgetTextEvidence:'18 000 сом'}, {decision:{...second.decision,risk:'rental_period_missing'}}]) {
    const html = comparePair(first, {...second, ...patch}, spec).html
    expect(html).not.toContain('(+')
    expect(html).toContain('ОЗУ: <b>8 ГБ</b>')
    expect(html).toContain('ОЗУ: <b>16 ГБ</b>')
  }
  expect(comparePair(first, second, {...spec,rentalCategory:'office'}).html).not.toContain('(+')
})

const tablet = (card: Visible, title: string, desc: string): Visible => ({...card, title, desc, params:undefined})
const noPlan = {userWant:'Планшет',queries:['планшет']}

test('compare labelled title capacity with seller capacity without treating free space as total', () => {
  const left = tablet(first,'Планшет, память 64 ГБ, Wi-Fi','Tab A7\nАккумулятор:\nСостояние: 88%')
  const right = tablet(second,'Планшет','Tab B8\nПамять: 128 GB (доступно около 110 ГБ)\nВ комплекте кабель')
  const {html, keyboard} = comparePair(left,right,noPlan)
  expect(html).toContain('№ 21: +2 200 сом · +64 ГБ')
  expect(html).toContain('<b>64 ГБ</b>')
  expect(html).not.toContain('(+2 200)')
  expect(html).toContain('128 GB (доступно около 110 ГБ)')
  const [one,two] = html.split('<b>21. ')
  expect(one).toContain('Сост. АКБ: 88%')
  expect(one).not.toContain('кабель')
  expect(two).toContain('Комплект: кабель')
  expect(two).toContain('<b>128 ГБ</b>')
  expect(two).not.toContain('88%')
  expect(html).not.toMatch(/Уточни|Здравствуйте|Указано только|Отличия/)
  expect(keyboard.inline_keyboard).toEqual([])
  const reverse = comparePair(right,left,noPlan).html
  expect(reverse).toContain('№ 21: +2 200 сом · +64 ГБ')
  expect(reverse.indexOf('<b>128 ГБ</b>')).toBeLessThan(reverse.indexOf('<b>64 ГБ</b>'))
})

test('keep ambiguous capacities on their listing without a prompt or a spurious difference', () => {
  const other = tablet(second,'Планшет, память 256 ГБ','Tab A10')
  for (const card of [
    tablet(first,'Планшет, память 32 ГБ','Продаю Tab A9 на 64гб'),
    {...tablet(first,'Планшет','Память: 64 ГБ'), params:{Память:'32 GB'}},
  ]) {
    const v = comparePair(card,other,noPlan)
    expect(v.html).toContain('Память: расхождение (32 ГБ и 64 ГБ)')
    expect(v.html).toContain('256 ГБ')
    expect(v.html).not.toMatch(/Уточни|Память: <b>/)
    expect(v.keyboard.inline_keyboard).toEqual([])
  }
})

test('do not compare accessories or optional capacity as installed memory', () => {
  const known = tablet(second,'Планшет, память 128 ГБ','Tab A10')
  for (const desc of ['Tab A9 с картой на 64 ГБ','Поддерживает:\nПамять: 64 ГБ','Память: доступно 64 ГБ','Tab A9\nВ комплекте:\n- Карта на 64 ГБ']) {
    const card = tablet(first,'Планшет',desc)
    const v = comparePair(card,known,noPlan)
    expect(v.html).not.toMatch(/[+−]\d+ [ГТ]Б|<b>64 ГБ/)
    expect(v.html).toContain('128 ГБ')
  }
})

test('the price premium can buy less memory; never infer a delta from incomparable units or terms', () => {
  const left = tablet(first,'Планшет, память 128 ГБ','Tab A7')
  const right = tablet(second,'Планшет, память 64 ГБ','Tab B8')
  expect(comparePair(left,right,noPlan).html).toContain('№ 21: +2 200 сом · −64 ГБ')
  for (const patch of [{title:'Планшет, память 1 ТБ'}, {price:left.price}, {priceType:'negotiable'}, {currency:'USD'}]) {
    expect(comparePair(left,{...right,...patch},noPlan).html).not.toMatch(/[+−]\d+ [ГТ]Б/)
  }
})

test('Lalafo type 1 needs explicit non-negotiable terms for a price and capacity delta', () => {
  const offer = (card: Visible, gb: number, flag: unknown, type = 1): Visible => ({
    ...card, ...normalize({id:card.id, url:`/item-${card.id}`, title:`Планшет, память ${gb} ГБ`,
      price:card.price, currency:'KGS', price_type:type, is_negotiable:flag})!,
  })
  const left = offer(first, 64, false), right = offer(second, 128, false)
  expect(left.priceType).toBe('1')
  expect(comparePair(right, left, noPlan).html).toContain('№ 21: +2 200 сом · +64 ГБ')
  for (const other of [offer(first, 64, true), offer(first, 64, undefined),
    offer(first, 64, 'false'), offer(first, 64, false, 2), {...left, priceType:'fixed', isNegotiable:true}]) {
    expect(comparePair(other, right, noPlan).html).not.toContain('+2 200')
  }
})

test('compare complete device volumes consistently with the catalog and withhold a conflicting delta', () => {
  const a = {...tablet(first,'Apple iPad 9',''),params:{'Объём памяти':'64 GB'}}
  const b = {...tablet(second,'Планшет','Объем памяти: 128 ГБ'),params:{'Объем памяти':'128 ГБ'}}
  expect(comparePair(a,b,noPlan).html).toContain('№ 21: +2 200 сом · +64 ГБ')
  const byVolume = {...noPlan,compareBy:['Объём памяти']}
  const {html} = comparePair(a,b,byVolume)
  expect(html).toContain('№ 21: +2 200 сом · +64 ГБ')
  expect(html.match(/128 ГБ/g)).toHaveLength(1)
  expect(comparePair({...a,desc:'Память: 32 ГБ'},b,byVolume).html).not.toMatch(/[+−]\d+ ГБ/)
  const conflict = comparePair({...a,desc:'Память: 32 ГБ'},b,noPlan).html
  expect(conflict).toContain('Память: расхождение (32 ГБ и 64 ГБ)')
  expect(conflict).not.toMatch(/[+−]\d+ ГБ/)
  const twoClaims = comparePair({...a,desc:'Память: 32 ГБ\nОбъём памяти: 64 GB'},b,noPlan).html
  expect(twoClaims).toContain('«Память: 32 ГБ» и «Память: 64 GB»')
  expect(twoClaims).not.toMatch(/[+−]\d+ ГБ/)
  expect(comparePair({...a,title:'Ноутбук'},b,noPlan).html).not.toMatch(/[+−]\d+ ГБ/)
})
