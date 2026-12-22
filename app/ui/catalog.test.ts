import { expect, test } from 'bun:test'
import type { Match, Results } from '../domain'
import { emptyResult, notification, page } from './index'
import { parameters, requested } from './facts'

const make = (n: number, values: Partial<Match> = {}): Match => ({ id: String(n), title: `Товар ${n}`, url: `https://lalafo.kg/ad/${n}`, images: [], desc: '', price: 3000 + n, currency: 'KGS', decision: { fit: 'direct', condition: 'used', evidence: 'strong', risk: 'none', warnings: [] }, ...values })
const found = (cards: Match[], fields: string[] = []): Results => ({ spec: { userWant: 'варианты', queries: [], compareBy: fields }, cards, candidates: cards, collection: { raw: 86, failedQueries: 1, truncated: true, fxUnavailableSkipped: 3 }, selection: { inputCount: 80, acceptedCount: cards.length, uncertainCount: 0, rejectedCount: 80 - cards.length } })
const draw = (cards: Match[], fields: string[] = [], offset = 0, legacy = false) => page(cards, 0, offset, 'owned', found(cards, fields), 'asc', false, false, legacy)

test('sparse ordered fields and mixed currencies stay attached to their own source', () => {
  const cards = [make(1, { title: 'Модель <A>', params: { 'ОЗУ (ГБ)': 8, 'Кант': '—' }, url: 'https://lalafo.kg/ad/a?x=1&y=2' }), make(2, { currency: null, price: 0, params: { 'Накопитель': '256 ГБ', 'Кант': '—' } }), make(3, { currency: 'USD', price: null, priceKgs: 9999 })]
  const { html } = draw(cards, ['RAM', 'Накопитель', 'Кант', 'Фальшивая метка'])
  expect(html).toContain('<th align="left">ОЗУ · Накоп. · Кант</th>')
  expect(html).toContain('Модель &lt;A&gt;</a></td><td valign="top">8 ГБ · — · «—»</td>')
  expect(html).toContain('x=1&amp;y=2'); expect(html).toContain('0 валюта не указана'); expect(html).toContain('Цена не указана')
  expect(html).not.toContain('9999'); expect(html).not.toContain('Фальшивая метка')
  expect(html).toContain('Товар 2</a></td><td valign="top">— · 256 ГБ · «—»</td>')
  expect(html).toContain('Товар 3</a></td><td valign="top">— · — · —</td>')
  expect(html).toContain('<th align="left">Вариант · Цена ↑</th>')
  expect(html.match(/8 ГБ/g)).toHaveLength(1)
  const [visible, meta] = html.split('<details><summary>Как отбирали')
  expect(visible).toContain('>1. <b>3 001 сом</b><br/><a')
  expect(visible).not.toContain('Собрано'); expect(meta).toContain('без курса не проверено: 3')
})

test('shared facts lift only on this page; unknown condition legend binds to the affected listing', () => {
  const cards = [1, 2, 3].map(n => make(n, { params: { 'ОЗУ (ГБ)': 16 }, decision: { fit: 'possible', evidence: 'weak', condition: n === 2 ? 'used' : 'unknown', risk: 'none', warnings: n === 2 ? [] : ['Состояние в источнике не указано.'] }, desc: n === 1 ? 'Включается.\nНо без кабеля не работает.' : '' }))
  const { html, keyboard } = draw(cards, ['RAM'], 19)
  expect(html).toContain('С оговорками: 3'); expect(html).toContain('У всех: ОЗУ 16 ГБ'); expect(html).not.toContain('>Кратко</th>')
  expect(html).toContain('>20.* <a'); expect(html).toContain('>21. <a'); expect(html).toContain('>22.* <a')
  expect(html.match(/<th /g)).toHaveLength(2)
  expect(html).toContain('Товар 1</a><br/>«Включается. Но без кабеля не работает.»');expect(html.match(/Состояние (?:в источнике )?не указано/g)).toHaveLength(1)
  expect(JSON.stringify(keyboard)).toContain('r:owned:n:21'); expect(JSON.stringify(keyboard)).not.toContain('/ad/')
  const legacy = draw(cards, ['RAM'], 19, true).html
  expect(legacy).toContain('ОЗУ: 16 ГБ'); expect(legacy).toContain('Состояние не указано'); expect(legacy).not.toMatch(/<table|<p>|<br|<details/)
})

test('long opaque seller links are never truncated, skipped or counted as hidden matches', () => {
  const cards = Array.from({ length: 45 }, (_, i) => make(i + 1, { url: 'https://lalafo.kg/ad/' + i + '?' + 'a&'.repeat(300) }))
  for (const legacy of [false, true]) {
    let start = 0
    while (start < cards.length) {
      const { end, html, keyboard } = page(cards, start, 12, 'token', found(cards), 'desc', false, start > 0, legacy)
      expect(end).toBeGreaterThan(start); expect(Buffer.byteLength(html)).toBeLessThanOrEqual(legacy ? 4096 : 32767)
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]!.replaceAll('&amp;', '&'))
      expect(hrefs).toEqual(cards.slice(start, end).map(c => c.url))
      expect(JSON.stringify(keyboard).includes('r:token:next')).toBe(end < cards.length)
      expect(JSON.stringify(keyboard).includes('r:token:back')).toBe(start > 0)
      if (end < cards.length) expect(Buffer.byteLength(html) + Buffer.byteLength(cards[end]!.url.replaceAll('&', '&amp;'))).toBeGreaterThan(legacy ? 4096 : 32767 - 300)
      start = end
    }
  }
})

test('source title compression keeps distinguishing suffixes and never promotes a dependent clause', () => {
  const cards = ['Белый, 100 %', 'Синий, 87 %'].map((s, i) => make(i, { title: 'IPhone 13, Б/у, 128 ГБ, ' + s }))
  const html = draw(cards).html
  expect(html).toContain('<caption>IPhone 13, Б/у, 128 ГБ</caption>'); expect(html).toContain('>Белый, 100 %</a>'); expect(html).toContain('>Синий, 87 %</a>')
  const mixed = cards.map((c, i) => ({ ...c, title: `Работает, ${i ? 'если заменить плату' : 'но только от сети'}` }))
  for (const card of mixed) expect(draw(mixed).html).toContain(`>${card.title}</a>`)
})

test('a malformed multi-value parameter invalidates it; fallback never interpolates a title or description as RAM', () => {
  const c = make(1, { title: 'Ноутбук 64 ГБ', desc: 'ОЗУ: 32 ГБ', params: [{ name: 'ОЗУ (ГБ)', values: [16, { id: 81 }] }, ['Пробег (км)', 'от 80 до 120']] })
  expect(parameters(c).has('ОЗУ')).toBeFalse(); expect(parameters(c).get('Пробег')?.value).toBe('от 80 до 120 км')
  expect(requested(['Цена', ' RAM ', 'Оперативная память', 'CPU', '64 ГБ', 'Storage', 'GPU', 'Цвет'])).toEqual(['ОЗУ', 'Процессор', 'Накопитель', 'Видеокарта'])
})

test('notification keeps caveated group and working standalone source; empty search has watch opener', () => {
  const card = make(1, { budgetTextEvidence: '27 000 сом в месяц', price: null, decision: { fit: 'possible', risk: 'rental_period_missing', evidence: 'weak', condition: 'unknown', warnings: [] } })
  const { html } = notification([card], { userWant: '<офис>', queries: [] })
  expect(html).toContain('&lt;офис&gt;'); expect(html).toContain('В описании: «27 000 сом в месяц»'); expect(html).toContain('С оговорками: 1')
  expect(html).toContain(`<b>Цена не указана</b></td><td valign="top">1. <a href="${card.url}">`)
  expect(() => notification(Array(6).fill(card), { userWant: '', queries: [] })).toThrow()
  expect(JSON.stringify(emptyResult(found([]), 'empty').keyboard)).toContain('r:empty:bell')
})

test('detail enrichment fills a hole without mutating or replacing complete feed fields', () => {
  const item = make(7, { params: { 'ОЗУ': '8 ГБ', 'Год': '' }, comparisonParams: { 'RAM': '16 ГБ', 'Год': 2020 } })
  const row = parameters(item)
  expect(row.get('Год')?.value).toBe('2020'); expect(row.get('ОЗУ')?.value).toBe('8 ГБ')
  expect(item.params).toEqual({ 'ОЗУ': '8 ГБ', 'Год': '' })
})

test('offices prioritize location, keep caveats with the right numbers and skip fragments', () => {
  const decision = { fit: 'possible' as const, condition: 'unknown', evidence: 'moderate', risk: 'none', warnings: ['Состояние в источнике не указано.'] }
  const title = 'Сдаю Офис целиком: Колл-центр, Нотариус, 43 м², В бизнес центре, С ремонтом, С отдельным входом'
  const cards = [
    make(1, { title, city: 'Бишкек', params: { Категория: 'Офисы', 'Район Бишкека': 'Филармония' }, desc: 'м',
      decision: { ...decision, risk: 'missing', warnings: ['Материальная деталь запроса отсутствует в описании.'] } }),
    make(2, { title: 'Сдаю помещение 25 кв. м. Адрес: Молодая Гвардия', desc: 'Сдаю помещение 25 кв. м.', city: 'Ош', decision }),
    make(3, { title: 'Сдаю кабинет 38м2', currency: 'USD', desc: 'Можно все вместе либо по отдельности.',
      decision: { ...decision, risk: 'rental_period_missing' } }),
  ]
  const { html } = draw(cards, [], 45)
  const [table, foot] = html.split(/(?=<p>У всех: состояние не указано)/u)
  expect(table).toContain('Сдаю офис целиком, 43 м², с отдельным входом</a>')
  expect(table).toContain('Бишкек · Филармония')
  expect(table).not.toMatch(/«м»|«Сдаю помещение|Состояние не указано|нет важной детали|Колл-центр/)
  expect(table).toContain('<br/>Ош</td>')
  expect(table.split('>48. <a')[1]).toContain('Уточните, за какой период указана цена')
  expect(table).toContain('«Можно все вместе либо по отдельности.»')
  expect(foot).toContain('Не все условия запроса подтверждены: № 46<')
  expect(foot).toContain('№ 46</b> Колл-центр, Нотариус, В бизнес центре, С ремонтом')
  expect(html.match(/состояние не указано/giu)).toHaveLength(1)
  expect(draw(cards, [], 45, true).html).toContain(title)
})

test('do not split a seller restriction or fill empty columns with repeats', () => {
  const title = 'Сдаю Часть офиса: 12 м², только ночью, без мебели'
  const { html } = draw([make(1, { title, desc: 'м' }), make(2, { title: 'Офис', desc: 'Офис.' })])
  expect(html).toContain(`${title}</a>`)
  expect(html.match(/<th /g)).toHaveLength(2)
  expect(html).not.toContain('«м»')
  const extra = draw([make(3, { title: 'Кабинет', city: 'Ош', desc: 'Адрес: Алымбек-Датка 281.\n\n' + 'Длинное описание. '.repeat(10) })])
  expect(extra.html).toContain('Ош · «Адрес: Алымбек-Датка 281.»')
})

test('a watch notification names the subscription and shows the applied budget, not the obsolete amount', () => {
  const card = make(1, { title: 'Офис', city: 'Бишкек', params: { 'Район Бишкека': 'Вефа ТЦ' } })
  const { html } = notification([card], { id: 17, userWant: 'Офис до 50000 сом', queries: ['офис'], priceMax: 30000, budgetOverride: true })
  expect(html).toContain('№ 17')
  expect(html).toContain('до 30 000 сом')
  expect(html).not.toContain('50000')
  expect(html).toContain('Бишкек · Вефа ТЦ')
  expect(html).toContain('/track')
})

const sameCopy = (n: number, price: number, patch: Partial<Match> = {}) => make(n, {
  title:'Планшет, память 64 ГБ, золотой', desc:'Планшет в хорошем состоянии. В комплекте чехол и зарядка.', price,
  ...patch,
})

test('a matching text points to the cheapest visible number in either order, without merging offers', () => {
  const cheap = sameCopy(6, 12500, {priceKgs: 14000})
  const higher = sameCopy(13, 13000, {priceKgs: 10000})
  const black = sameCopy(12, 11000, {title:'Планшет, память 64 ГБ, чёрный'})
  for (const legacy of [false,true]) {
    for (const cards of [[cheap,black,higher], [higher,black,cheap]]) {
      const v = draw(cards, [], 5, legacy)
      const target = cards.indexOf(cheap) + 6
      expect(v.html.match(/Заголовок и описание совпадают/g)).toHaveLength(1)
      expect(v.html.split(higher.url)[1]!.split('href=')[0]).toContain(`У № ${target} цена ниже на 500 сом`)
      expect([...v.html.matchAll(/href=\"([^\"]+)\"/g)].map(m => m[1])).toEqual(cards.map(c => c.url))
      expect(v.end).toBe(3)
    }
  }
})

test('text alone cannot override different specs, location, risk, currency or a hidden cheaper offer', () => {
  const first = sameCopy(1, 12000)
  const second = sameCopy(2, 13000)
  for (const patch of [{title:'Другой'}, {desc:first.desc+' Без кабеля.'}, {city:'Ош'}, {currency:'USD'},
    {price:12000}, {priceType:'negotiable'}, {params:{RAM:'16 ГБ'}}, {comparisonParams:{RAM:'8 ГБ'}},
    {decision:{...first.decision, risk:'suspicious'}}, {decision:{...first.decision, condition:'damaged'}}]) {
    expect(draw([first,{...second,...patch}]).html).not.toContain('цена ниже')
  }
  const cards = [first, second, sameCopy(3, 15000)]
  const next = page(cards,1,10,'next',found(cards),'asc',false,true)
  expect(next.html).toContain('У № 12 цена ниже на 2 000 сом')
  expect(next.html).not.toContain('У № 11')
  const rental = found(cards)
  rental.spec.rentalCategory = 'office'
  expect(page(cards,0,0,'office',rental,'asc',false,false).html).not.toContain('цена ниже')
})

test('optional price hints never displace a row or a photo and stay stable across gallery edits', () => {
  const cards = [sameCopy(1,12000),sameCopy(2,13000)]
  for (const c of cards) c.images = [`https://img5.lalafo.com/${c.id}.jpg`]
  const v = draw(cards)
  for (const html of [v.html,v.tableHtml!,v.gallery!(1,0).html]) expect(html).toContain('У № 1 цена ниже на 1 000 сом')
  for (const legacy of [false,true]) {
    const limit = legacy ? 4096 : 32767
    const baseline = draw(cards,[],0,legacy).html
    const padding = limit - Buffer.byteLength(baseline) + 12
    const wide = cards.map((card, i) => i ? {...card, url:card.url + 'a'.repeat(legacy ? padding : Math.ceil(padding/2))} : card)
    const tight = draw(wide,[],0,legacy)
    expect(tight.end).toBe(2)
    expect(tight.html).not.toContain('цена ниже')
    expect(tight.html).toContain(wide[1]!.url)
    if (!legacy) expect(tight.html.match(/<img /g)).toHaveLength(2)
  }
})

test('short tablet rows preserve distinguishing attributes and never collapse a conflicting capacity', () => {
  const cards = ['Чёрный', 'Серый'].map((color,i) => make(i, {
    title:`Планшет, память 64 ГБ, Wi-Fi, Б/у, Классический цвет - ${color}`,
    desc:i ? 'Tab A8 на 128 ГБ' : 'Tab A7',
  }))
  const html = draw(cards).html
  expect(html).toContain('У обоих: Б/у · Wi-Fi')
  expect(html.match(/Wi-Fi/g)).toHaveLength(1)
  expect(html).toContain('Tab A7</a><br/>64 ГБ · Чёрный')
  expect(html).toContain('Tab A8 на 128 ГБ</a><br/>память 64 ГБ · Серый')
  expect(html).not.toContain('Классический цвет')
})

test('compact mobile rows keep the state and put capacity ahead of accessories', () => {
  const card = make(1, {title:'Планшет', desc:'Tab B8\nПамять: 128 GB\nВ комплекте чехол и кабель'})
  expect(draw([card]).html).toContain('Tab B8</a><br/>Б/у · 128 ГБ · Комплект: чехол и кабель')
  expect(draw([card],[],0,true).html).toContain('Б/у · 128 ГБ · Комплект: чехол и кабель')
})

test('price leads one native table; currency is shared only on a complete uniform page', () => {
  const cards = [make(1,{price:0}),make(2,{price:1234567,currency:'сом'}),make(3,{price:45,currency:'USD'})]
  const uniform = draw(cards.slice(0,2)).html
  expect(uniform.match(/<table striped>/g)).toHaveLength(1)
  expect(uniform).toContain('<th align="right">сом ↑</th><th align="left">Вариант</th>')
  expect(uniform.match(/сом/g)).toHaveLength(1)
  expect(uniform).toContain('<b>0</b></td><td valign="top">1. <a')
  expect(uniform).toContain('<b>1 234 567</b></td><td valign="top">2. <a')
  expect(uniform).not.toContain('Сравнить по номерам')
  const mixed = draw(cards).html
  expect(mixed).toContain('<b>1 234 567 сом</b>')
  expect(mixed).toContain('<b>45 USD</b>')
  const tail = page(cards,2,0,'next',found(cards),'asc',false,true)
  expect(tail.html).toContain('<th align="right">USD ↑</th>')
  for (const patch of [{price:null}, {currency:null}]) {
    const html = draw([make(1),make(2,patch)]).html
    expect(html).toContain('<th align="right">Цена ↑</th>')
    expect(html).toContain('<b>3 001 сом</b>')
  }
})

test('long bundles stay intact by number, while damage stays visible in the correct row', () => {
  const kit = 'по фото: Кабель; Чехол; Защитное стекло; Коробка'
  const cards = [make(1),make(2,{desc:'Комплектация по фото:\n- Кабель\n- Чехол\n- Защитное стекло\n- Коробка\n\nЕсть трещина на корпусе.'})]
  const {html} = draw(cards,[],12)
  const [table, more] = html.split('<details><summary>Детали по номерам</summary>')
  expect(table).not.toContain(kit)
  expect(table!.split('>14. <a')[1]).toContain('Есть трещина на корпусе.')
  expect(more).toContain(`<b>№ 14</b> Комплект: ${kit}`)
})

test('a missing or broken bundle item is not folded with secondary details', () => {
  for (const warning of ['Блок питания отсутствует','Без зарядки','Чехол повреждён','Кабель только за доплату']) {
    const kit = `Коробка; Защитное стекло; Инструкция; ${warning}`
    const {html} = draw([make(1),make(2,{params:{Комплектация:kit}})])
    expect(html.split('</table>')[0]!.split('>2. <a')[1]).toContain(`Комплект: ${kit}`)
  }
})

test('short differences get a separate column without repeating the price sort or shared facts', () => {
  const cards = [8,16].map((ram,i) => make(i,{params:{RAM:`${ram} ГБ`,SSD:'256 ГБ'}}))
  const r = found(cards,['RAM','SSD'])
  for (const sort of ['desc','fit'] as const) {
    const {html} = page(cards,0,0,'test',r,sort,false,false)
    expect(html.match(/<th /g)).toHaveLength(3)
    expect(html.match(/256 ГБ/g)).toHaveLength(1)
    expect(html).toContain('>ОЗУ</th>')
    expect(html).toContain('Товар 0</a></td><td valign="top">8 ГБ</td>')
    expect(html).not.toContain('Цена ↓')
    if (sort === 'desc') expect(html).toContain('>сом ↓</th>')
    else expect(html).toContain('По соответствию')
  }
})

test('tablet listings show a short bundle and battery reading once without duplicating GB and ГБ', () => {
  const title = 'Планшет, Apple, память 64 ГБ, 10" - 11", Wi-Fi, Б/у, Классический цвет - Серый'
  const cards = [
    make(11,{title,desc:'iPad Air 3\nПамять: 64 GB\nАккумулятор:\nСостояние: 90%\nВерсия: WI-FI+sim'}),
    make(12,{title,desc:'iPad Air 3\nВ комплекте коробка, чехол книжка на 360 и зарядка'}),
    make(17,{title,desc:'iPad Air 5 (2022)\nПроцессор: Apple M1\nЭкран: 10,9 дюйма Liquid Retina\nБлок питания отсутствует.'}),
  ]
  const [table] = draw(cards,[],10).html.split('</table>')
  const rows = table!.split('<tr><td')
  expect(rows[0]).toContain('У всех: Apple · Б/у · Wi-Fi')
  expect(rows[1]!.match(/64\s*(?:GB|ГБ)/giu)).toHaveLength(1)
  expect(rows[1]).toContain('Сост. АКБ: 90%')
  expect(rows[1]).toContain('WI-FI+sim')
  expect(rows[2]).toContain('Комплект: коробка, чехол книжка на 360 и зарядка')
  expect(rows[3]).toContain('Apple M1 · 10,9″ Liquid Retina')
  expect(rows[3]).toContain('Блок питания отсутствует.')
  const compared = draw(cards,['Память']).html
  expect(compared.match(/64\s*(?:GB|ГБ)/giu)).toHaveLength(1)
  expect(compared).toContain('У всех: Память 64 ГБ')
})

test('never merge different, incomplete or qualified tablet capacities', () => {
  for (const value of ['128 GB','64 ТБ','64 GB (доступно около 51 ГБ)','доступно 64 ГБ']) {
    const card = make(1,{title:'Планшет, память 64 ГБ, Б/у',desc:'iPad Air 3',params:{Память:value}})
    const {html} = draw([card])
    expect(html).toContain('память 64 ГБ')
    expect(html).toContain(`Память: ${value}`)
  }
})

test('same-model offers retain distinguishing colours alongside the whole short kit', () => {
  const cards = ['Чёрный','Золотой'].map((color,i) => make(i,{
    title:`Планшет, Apple, 10" - 11", Wi-Fi, Б/у, Классический цвет - ${color}`,
    desc:'iPad Air 3 поколения на 64гб\nВ комплекте коробка, чехол книжка на 360 и зарядка',
  }))
  const listing = draw(cards).html.split('</table>')[0]!
  expect(listing).toContain('Чёрный · Комплект: коробка, чехол книжка на 360 и зарядка')
  expect(listing).toContain('Золотой · Комплект: коробка, чехол книжка на 360 и зарядка')
})

test('requested storage and condition use complete mobile feed atoms once, preserving the linked model and kit', () => {
  const cards = [
    make(1,{title:'Планшет, Apple, память 64 ГБ, 10" - 11", Wi-Fi, Б/у, Классический цвет - Черный',desc:'iPad Air 3 поколения на 64гб\nВ комплекте коробка и зарядка'}),
    make(2,{title:'Планшет, Apple, память 128 ГБ, Wi-Fi, Б/у, Классический цвет - Золотой'}),
    make(3,{title:'Планшет, Apple, Б/у',desc:'iPad 10 поколения на 256гб с поддержкой сим карты',params:{Состояние:'Б/у'}}),
  ]
  const original = structuredClone(cards)
  const {html} = draw(cards,['Память','Состояние'])
  expect(html.match(/Б\/у/g)).toHaveLength(1)
  expect(html).toContain('Состояние Б/у')
  expect(html).toContain('>Память</th>')
  expect(html).not.toContain('нет данных')
  for (const [i,size] of [64,128,256].entries()) {
    const row = html.split('<tr><td')[i+1]!
    expect(row).toContain(`href="${cards[i]!.url}"`)
    expect(row).toContain(`>${size} ГБ</td>`)
    expect(row.match(/\d+\s*(?:ГБ|GB)/giu)).toHaveLength(1)
  }
  expect(html).toContain('>iPad Air 3 поколения</a>')
  expect(html).toContain('Комплект: коробка и зарядка')
  expect(html).toContain('Золотой')
  expect(html).toContain('с поддержкой сим карты')
  expect(cards).toEqual(original)
})

test('a missing capacity never becomes free space, removable storage or an optional upgrade', () => {
  const unknown = ['iPad Air 3 с картой на 64 ГБ','Tab A9 microSD на 64 ГБ','Tab A9 SSD на 64 ГБ',
    'iPad Air 3\nВ комплекте:\n- Карта на 64 ГБ','iPad Air 3\nПоддерживает до 64 ГБ','iPad Air 3\nСвободно 64 ГБ']
  const cards = unknown.map((desc,i) => make(i,{title:'Планшет, Б/у',desc}))
  cards.push(make(unknown.length,{title:'Планшет, память 128 ГБ, Б/у',desc:'iPad 9'}))
  const {html} = draw(cards,['Память'])
  expect(html.match(/>—<\/td>/g)).toHaveLength(unknown.length)
  expect(html).toContain('>128 ГБ</td>')
  expect(html).not.toContain('>64 ГБ</td>')
})

test('a conflict or a seller qualification cannot disappear behind a common field', () => {
  const title = 'Планшет, Apple, память 64 ГБ, Б/у'
  const {html} = draw([
    make(1,{title,desc:'iPad Air 3 на 128гб'}),
    make(2,{title,desc:'iPad Air 4',params:{Память:'64 GB (доступно 51 ГБ)',Состояние:'Новое'}}),
    make(3,{title,desc:'iPad Air 5',params:{Память:'256 ГБ'}}),
  ],['Память','Состояние'])
  const rows = html.split('<tr><td')
  expect(rows[1]).toContain('на 128гб')
  expect(rows[1]).toContain('64 ГБ')
  expect(rows[2]).toContain('64 GB (доступно 51 ГБ) · Новое')
  expect(rows[2]).toContain('Б/у')
  expect(rows[3]).toContain('память 64 ГБ')
  expect(rows[3]).toContain('256 ГБ · Б/у')
  expect(html).not.toContain('У всех: Память')
})

test('capacity annotations stay intact and a conflicting seller value stays with its row', () => {
  const title = 'Планшет, Apple, память 64 ГБ, Wi-Fi, Б/у'
  const cards = [
    make(1,{title,desc:'iPad Air 3\nПамять: 64 ГБ (доступно около 51 ГБ)'}),
    make(2,{title,desc:'iPad Air 4\nПамять: 128 GB',params:{Память:'64 ГБ'}}),
    make(3,{title,desc:'Apple iPad 7 поколения 64gb'}),
  ]
  const rows = draw(cards,['Память']).html.split('<tr><td')
  expect(rows[1]).toContain('64 ГБ (доступно около 51 ГБ)</td>')
  expect(rows[1]!.match(/64 ГБ/g)).toHaveLength(1)
  expect(rows[2]).toContain('В описании: «Память: 128 GB»')
  expect(rows[2]).toContain('>64 ГБ</td>')
  expect(rows[3]).toContain('>Apple iPad 7 поколения</a>')
  expect(rows[3]).not.toContain('64gb')
})

test('requested condition comes from the source, never a selector guess, and damage remains visible', () => {
  const title = 'Планшет, Apple, память 64 ГБ'
  const cards = [
    make(1,{title,condition:'new'}),
    make(2,{title}),
    make(3,{title:title + ', Б/у',condition:'damaged'}),
  ]
  const rows = draw(cards,['Состояние','Память']).html.split('<tr><td')
  expect(rows[1]).toContain('>Новое</td>')
  expect(rows[1]).not.toContain('Б/у')
  expect(rows[2]).toContain('>—</td>')
  expect(rows[2]).not.toContain('Б/у')
  expect(rows[3]).toContain('Есть повреждение или неисправность')
  expect(rows[3]).toContain('>—</td>')
})

test('moving condition out of the title keeps the exact display, processor, kit and missing charger', () => {
  const card = make(17,{
    title:'Планшет, Apple, память 64 ГБ, 10" - 11", Wi-Fi, Б/у',
    desc:'iPad Air 5 (2022)\nПроцессор: Apple M1\nПамять: 64 ГБ\nЭкран: 10,9 дюйма Liquid Retina\nВ комплекте оригинальный кабель\nБлок питания отсутствует.',
  })
  const {html} = draw([card],['Память','Состояние'])
  expect(html).toContain('64 ГБ\u2009·\u2009Б/у')
  expect(html).toContain('Apple M1 · 10,9″ Liquid Retina')
  expect(html).toContain('оригинальный кабель')
  expect(html).toContain('Блок питания отсутствует.')
})

test('mobile volume and new condition fill their own slots on feed and seller titles', () => {
  const cards = [
    make(1,{title:'Планшет, Apple, память 128 ГБ, 10" - 11", 5G, Новый, Классический цвет - Синий',params:{Состояние:'Новый'}}),
    make(2,{title:'Apple iPad 10-го поколения',params:{Бренд:'Apple','Объём памяти':'64 GB'},desc:'Память 64 ГБ, доступно ~51,26 ГБ'}),
    make(3,{title:'Другой заголовок',comparisonParams:[{name:'Тип планшета',value:'Классический'},{name:'Объем памяти',value:'32 ГБ'}]}),
    make(4,{title:'Планшет, Apple, 4G (LTE), Б/у',desc:'iPad Air 4 sim на 256гб'}),
  ]
  const snapshot = structuredClone(cards)
  const rows = draw(cards,['Память','Состояние']).html.split('<tr><td')
  expect(rows[1]).toContain('>Планшет Apple</a>')
  expect(rows[1]).toContain('10–11″ · 5G · Синий')
  expect(rows[1]).toContain('>128 ГБ · Новый</td>')
  expect(rows[1]!.match(/Новый/g)).toHaveLength(1)
  expect(rows[2]).toContain('>64 ГБ (доступно ~51,26 ГБ) · —</td>')
  expect(rows[3]).toContain('>32 ГБ · —</td>')
  expect(rows[4]).toContain('>iPad Air 4 sim</a>')
  expect(rows[4]).toContain('>256 ГБ · Б/у</td>')
  expect(cards).toEqual(snapshot)
})

test('only explicit device storage qualifies; conflicting source values and qualifications stay visible', () => {
  const title = 'Apple iPad 9'
  const cards = [
    make(1,{title,desc:'Объём памяти: 128 ГБ'}),
    make(2,{title,params:{'Объем памяти':'256 ГБ'},desc:'Объем памяти: 64 ГБ'}),
    make(3,{title:'Планшет, память 32 ГБ, Б/у',params:{'Объём памяти':'64 GB'}}),
    make(4,{title,params:{'Объем памяти':'128','Оперативная память':'8 ГБ'}}),
    make(5,{title:'Ноутбук',params:{'Объём памяти':'16 ГБ'}}),
    make(6,{title,desc:'Дополнительно:\nОбъем памяти: 128 ГБ'}),
    make(7,{title,desc:'Объём памяти: 128 ГБ\nтолько за доплату'}),
    make(8,{title,desc:'В комплекте:\n- Объём памяти: 64 ГБ'}),
    make(9,{title,params:{'Объём памяти':'до 512 ГБ'}}),
  ]
  const rows = draw(cards,['Память']).html.split('<tr><td')
  expect(rows[1]).toContain('>128 ГБ</td>')
  expect(rows[2]).toContain('Объем памяти: 256 ГБ')
  expect(rows[2]).toContain('>64 ГБ</td>')
  expect(rows[3]).toContain('32 ГБ')
  expect(rows[3]).toContain('Объём памяти: 64 GB')
  for (const row of rows.slice(3)) expect(row).toContain('>—</td>')
})

test('only complete, short, positive accessory lists use the page key; never hide seller terms', () => {
  const kit = (n: number, value: string) => make(n,{params:{Комплектация:value}})
  const limits = ['Чехол за доплату','по фото: Зарядка','Кабель не работает','Без блока питания','Зарядка или чехол']
  const cards = [kit(1,'Чехол'),kit(2,'Зарядка, Стилус'),...limits.map((s,i)=>kit(i+3,s))]
  const {html} = draw(cards)
  expect(html).toContain('+\u00a0Чехол')
  expect(html).toContain('+\u00a0Зарядка, Стилус')
  expect(html.match(/\+ в комплекте/g)).toHaveLength(1)
  for (const text of limits) expect(html.split('</table>')[0]).toContain(`Комплект: ${text}`)
  expect(draw(cards.slice(1)).html).toContain('Комплект: Зарядка, Стилус')
  expect(draw(cards,[],0,true).html).toContain('Комплект: Чехол')
  expect(draw(cards,['Комплектация']).html).not.toContain('+ в комплекте')
})

test('an explicit source brand can complete a page caption, but a guessed or conflicting brand cannot', () => {
  const first = make(1,{title:'Планшет, Apple, Wi-Fi, Б/у',desc:'iPad Air 3'})
  const second = make(2,{title:'Apple iPad 9',params:{Бренд:'Apple'}})
  expect(draw([first,second]).html).toContain('У обоих: Apple')
  for (const params of [{},{Бренд:'Samsung'}]) {
    expect(draw([first,{...second,params}]).html).not.toContain('У обоих: Apple')
    expect(draw([{...first,params:{Бренд:'Samsung'}},second]).html).not.toContain('У обоих: Apple')
  }
})

test('a narrow comparison keeps the condition beside the capacity without extra tags', () => {
  const {html} = draw([make(1,{title:'Планшет, память 128 ГБ, Б/у',params:{Гарантия:'Продолжительная'}})],['Память','Состояние','Гарантия'])
  expect(html).toContain('128 ГБ\u2009·\u2009Б/у\u2009·\u2009Продолжительная</td>')
})
