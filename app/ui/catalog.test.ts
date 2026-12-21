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
  expect(html).toContain('Модель &lt;A&gt;</a><br/>ОЗУ: 8 ГБ · Кант: «—»')
  expect(html).toContain('Товар 2</a><br/>Накопитель: 256 ГБ · Кант: «—»')
  expect(html).toContain('x=1&amp;y=2'); expect(html).toContain('0 валюта не указана'); expect(html).toContain('Цена не указана')
  expect(html).not.toContain('9999'); expect(html).not.toContain('Фальшивая метка')
  expect(html).toContain('<th>2</th><td>— · 256 ГБ · «—»</td>')
  const [visible, meta] = html.split('<details><summary>Как отбирали')
  expect(visible!.split('<details>')[0]).toContain('<b>3 001 сом</b> · <a')
  expect(visible).not.toContain('Собрано'); expect(meta).toContain('без курса не проверено: 3')
})

test('shared facts lift only on this page; unknown condition legend binds to the affected listing', () => {
  const cards = [1, 2, 3].map(n => make(n, { params: { 'ОЗУ (ГБ)': 16 }, decision: { fit: 'possible', evidence: 'weak', condition: n === 2 ? 'used' : 'unknown', risk: 'none', warnings: n === 2 ? [] : ['Состояние в источнике не указано.'] }, desc: n === 1 ? 'Включается.\nНо без кабеля не работает.' : '' }))
  const { html, keyboard } = draw(cards, ['RAM'], 19)
  expect(html).toContain('С оговорками: 3'); expect(html).toContain('У всех: ОЗУ 16 ГБ'); expect(html).not.toContain('>Кратко</th>')
  expect(html).toContain('<b>20.</b>*'); expect(html).not.toContain('<b>21.</b>*'); expect(html).toContain('<b>22.</b>*')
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
  expect(html).toContain('<p>IPhone 13, Б/у, 128 ГБ</p>'); expect(html).toContain('>Белый, 100 %</a>'); expect(html).toContain('>Синий, 87 %</a>')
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
  expect(html).toContain(`<b>Цена не указана</b> · <a href="${card.url}">`)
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
  expect(table).toContain('<br/>Ош</p>')
  expect(table.split('<b>48.</b>')[1]).toContain('Уточните, за какой период указана цена')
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
  expect(html).not.toContain('<table')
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
  expect(html).toContain('Tab A7</a><br/>64 ГБ · Wi-Fi · Б/у · Чёрный')
  expect(html).toContain('Tab A8 на 128 ГБ</a><br/>память 64 ГБ · Wi-Fi · Б/у · Серый')
  expect(html).not.toContain('Классический цвет')
})

test('compact mobile rows keep the state and put capacity ahead of accessories', () => {
  const card = make(1, {title:'Планшет', desc:'Tab B8\nПамять: 128 GB\nВ комплекте чехол и кабель'})
  expect(draw([card]).html).toContain('Tab B8</a> · Б/у<br/>128 ГБ · Комплект: чехол и кабель')
  expect(draw([card],[],0,true).html).toContain('Б/у · 128 ГБ · Комплект: чехол и кабель')
})
