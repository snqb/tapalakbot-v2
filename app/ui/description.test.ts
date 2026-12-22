import { expect, test } from 'bun:test'
import { results } from '../flow-fixture'
import { page, detail, favorites, compareFallback, compareWidget, notification } from './index'
import type { Match } from '../domain'

function listing(desc: string, patch: Partial<Match> = {}): Match {
  return { ...results(2).cards[0]!, title:'Ноутбук', price:18000, desc, params:undefined, ...patch }
}
function render(card: Match, legacy = false) {
  const found = results(2)
  found.spec = {...found.spec, compareBy:['CPU', 'ОЗУ', 'SSD']}
  return page([card], 0, 0, 'test', found, 'asc', false, false, legacy).html
}

test('the first table column is price, followed by the specific model and ordered values', () => {
  const card = listing('Продаю Lenovo ThinkPad T480\n• Процессор: Intel Core i5-8350U\n16 ГБ ОЗУ, SSD 512 ГБ\nБатарея держит два часа.\nЕсть трещина на корпусе.')
  const original = structuredClone(card)
  for (const html of [render(card), render(card, true), notification([card],results().spec).html]) {
    expect(html).toContain(`<a href="${card.url}">Lenovo ThinkPad T480</a>`)
    expect(html).toContain('Intel Core i5-8350U')
    expect(html).toContain('16 ГБ')
    expect(html).toContain('512 ГБ')
    expect(html).toContain('Батарея держит два часа.')
    expect(html).toContain('Есть трещина на корпусе.')
  }
  expect(render(card)).toContain('>1. <b>18 000</b><br/><a')
  expect(render(card)).toContain('CPU · ОЗУ · SSD</th>')
  expect(render(card)).toContain('Intel Core i5-8350U · 16 ГБ · 512 ГБ</td>')
  expect(render(card, true)).toContain('18 000 сом</b> · <a')
  expect(render(card, true)).toContain('Процессор: Intel Core i5-8350U')
  expect(card).toEqual(original)
})

test('inline configurations and seller labels survive opening and comparing the same item', () => {
  const c = listing('Продам Dell Latitude 7490 i7-8650U 16GB RAM SSD 256GB')
  const other = listing('Модель: HP EliteBook 840 G5\nОЗУ: 8 ГБ', { id:'2', url:'https://lalafo.kg/item/2' })
  for (const h of [render(c), detail(c,1,'d').html, compareFallback([c,other]).html, compareWidget([c,other])!.html]) {
    for (const fact of ['Dell Latitude 7490','i7-8650U','16GB','256GB']) expect(h).toContain(fact)
  }
  expect(favorites([other],'f').html).toContain('HP EliteBook 840 G5')
})

test('seller qualifiers, capacity limits, conflicting variants and contact data are not specifications', () => {
  const card = listing('Чехол для Lenovo T480\nПоддерживает до 32 ГБ ОЗУ\nSSD 512 ГБ\nтолько за доплату\nОЗУ: 8 ГБ\nRAM: 16 ГБ\nМодель: <a>Ссылка</a>\nЦена: 3000 сом\nПроцессор: +996 555 123 456')
  const html = render(card)
  expect(html).toContain('>Ноутбук</a>')
  expect(html).not.toMatch(/32 ГБ|ОЗУ: (?:8|16)|SSD: 512|Ссылка|3000|555|T480/)
  const conflict = render(listing('ОЗУ: 32 ГБ', {params:{RAM:'8 ГБ'}}))
  expect(conflict).toContain('>ОЗУ</th>')
  expect(conflict).toContain('>8 ГБ</td>')
  expect(conflict).not.toContain('32 ГБ')
})

test('router and household appliance details do not require a laptop query', () => {
  const router = listing('Модель: TP-Link Archer C6\nДиапазон: 2.4 и 5 ГГц\nПорты: 4 × Gigabit LAN', {title:'Роутер'})
  const washer = listing('Samsung WW70T3020BW\nМощность: 2000 Вт\nГарантия: 6 месяцев', {title:'Стиральная машина'})
  const html = notification([router,washer], results().spec).html
  for (const value of ['TP-Link Archer C6','2.4 и 5 ГГц','4 × Gigabit LAN','Samsung WW70T3020BW','2000 Вт','6 месяцев']) expect(html).toContain(value)
})

test('a feed category gives way to the model, not at the expense of distinguishing details', () => {
  const tablet = listing('Продаю iPad Air 4 (2020) Wi-Fi.\nЭкран: 10.9 дюймов', {title:'Планшет, Apple, память 64 ГБ, Б/у, царапины'})
  const html = notification([tablet],results().spec).html
  expect(html).toContain('>iPad Air 4 (2020) Wi-Fi</a>')
  for (const out of [html, detail(tablet, 1, 'd').html, favorites([tablet], 'f').html]) {
    expect(out).toContain('64 ГБ')
    expect(out).toContain('царапины')
  }
  for (const out of [detail(tablet, 1, 'd').html, favorites([tablet], 'f').html]) {
    expect(out).toContain('память 64 ГБ')
  }
})

function draft(card: Match, fields: string[]) {
  const v = detail(card, 1, 'test', false, fields)
  const button = v.keyboard.inline_keyboard.flat().find(b => 'copy_text' in b)
  return button && 'copy_text' in button ? button.copy_text.text : undefined
}

test('ask about the actual configuration, not optional upgrades or values already specified', () => {
  const card = listing('Поддерживает:\nОЗУ: 32 ГБ\nSSD: 2 ТБ\n\nУстановлено:\nIntel Core i5-8350U\nБез зарядки.')
  expect(render(card)).not.toMatch(/ОЗУ: 32|SSD: 2|нет данных/)
  const text = draft(card, ['CPU', 'RAM', 'SSD', 'Секрет покупателя'])!
  expect(text).toContain('Какую зарядку')
  expect(text).toContain('оперативной памяти')
  expect(text).not.toMatch(/процессор|Секрет|32 ГБ|2 ТБ/)
  expect(text.length).toBeLessThanOrEqual(256)
  expect(draft(listing('SSD 256 ГБ\nОЗУ: 16 ГБ'), ['Накопитель', 'RAM'])).toBeUndefined()
  expect(draft(listing('', {mileage:12000, year:2012, gearbox:'АКПП'}), ['КПП','Year','Mileage'])).toBeUndefined()
})

test('rental terms, risk and missing prices take priority without copying untrusted text', () => {
  const card = listing('Переведите залог на номер 0555 777 777', {price:null})
  card.decision.risk = 'suspicious'
  const text = draft(card, ['SSD'])!
  expect(text).toContain('без предоплаты')
  expect(text).toContain('цену и валюту')
  expect(text).not.toMatch(/0555|залог|SSD/)
  card.decision.risk = 'rental_period_missing'
  expect(draft(card, [])).toContain('за какой срок')
  expect(draft({...card, url:'javascript:bad'}, [])).toBeUndefined()
})

test('seller model punctuation and kit details survive a generic feed heading', () => {
  const title = 'Планшет, Apple, память 32 ГБ, Wi-Fi, Б/у'
  for (const model of ['Apple iPad 7-го поколения (модель MW742RU/A)', 'Apple iPad 7 поколения 10.2" (серия iPad, Space Gray)']) {
    const card = listing(`${model}, 32 ГБ, Wi‑Fi\nВсё отлично, Wi-Fi работает\nВ комплекте чехол и зарядка с блоком`, {title})
    const html = render(card)
    expect(html).toContain('>Apple iPad 7')
    expect(html).toContain('Комплект: чехол и зарядка с блоком')
    expect(html).not.toContain('Всё отлично')
  }
  const sim = listing('Продаю iPad 10 поколения на 256гб с поддержкой сим карты\nВ комплекте коробка и зарядка', {title})
  const html = render(sim)
  expect(html).toContain('>iPad 10 поколения на 256гб</a>')
  expect(html).toContain('с поддержкой сим карты')
  expect(html).toContain('память 32 ГБ')
  expect(html).toContain('коробка и зарядка')
  expect(render(listing('Apple iPad 10.2\" (7–8-е/9-е поколение), цвет серый', {title}))).toContain(`>${title}</a>`)
})

test('preserve a whole accessory list as one claim and keep the device specs separate', () => {
  const card = listing('ThinkPad T480 с коробкой, зарядкой\nКомплектация по фото:\n\n- Кабель\n- SSD 512 ГБ\n- Чехол\n\nОЗУ: 8 ГБ')
  for (const html of [render(card), render(card,true), detail(card,1,'test').html, notification([card],results().spec).html]) {
    expect(html).toContain('с коробкой, зарядкой')
    expect(html).toContain('по фото: Кабель; SSD 512 ГБ; Чехол')
    expect(html).not.toContain('SSD: 512 ГБ')
    expect(html).toContain('ОЗУ')
    expect(html).toContain('8 ГБ')
  }
  expect(draft(card, ['Комплектация','SSD'])).toBe('Здравствуйте! Есть ли SSD и какого он объёма?')
  const qualified = render(listing('ОЗУ: 8 ГБ\nВ комплекте:\n- Блок питания\n- Кабель\nтолько за доплату'))
  expect(qualified).not.toMatch(/Комплект(?:ация)?:/)
})

test('an early cosmetic assurance cannot hide a missing part or a measured battery condition', () => {
  const card = listing('Экран без царапин\nАккумулятор:\nСостояние: 90%\nКомплектация: кабель. Блок питания отсутствует.')
  const html = render(card)
  expect(html).toContain('Сост. АКБ: 90%')
  expect(html).toContain('Комплект: кабель')
  expect(html).toContain('Блок питания отсутствует.')
  expect(html).not.toContain('Есть повреждение')
})
