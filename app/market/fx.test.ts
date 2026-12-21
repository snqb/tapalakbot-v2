import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { collect, collectInteractive } from './index'
import { kgsBounds } from './fx'

const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
  setSystemTime()
})
const office = {
  userWant: 'офис', queries: ['офис', 'кабинет', 'сдам офис'], rentalCategory: 'Аренда офисов',
  priceMin: 1, priceMax: 3, budgetCurrency: 'USD', allowRentalLeads: true,
}
const row = (id: number, price: number, currency = 'KGS') => ({ id, price, currency, url: `/ad/${id}`, title: 'Офис' })
function feed(date: string, usd = '87,50') {
  return new Response(`<CurrencyRates Date="${date}">
    <Currency ISOCode="USD"><Nominal>1</Nominal><Value>${usd}</Value></Currency>
    <Currency ISOCode="EUR"><Nominal>10</Nominal><Value>950</Value></Currency>
  </CurrencyRates>`)
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test('all keyword feeds start before FX; the late category keeps priority and only it gets rounded bounds', async () => {
  setSystemTime(new Date('2031-01-01T12:00:00Z'))
  const rate = Promise.withResolvers<Response>()
  const queries: URLSearchParams[] = []
  globalThis.fetch = (async input => {
    const url = new URL(String(input))
    if (url.hostname === 'www.nbkr.kg') return rate.promise
    const q = url.searchParams
    queries.push(q)
    if (q.has('category_id')) return Response.json({ items: [row(1, 87.5), row(2, 262.5), row(3, 263)] })
    const items = q.get('q') === 'офис' ? [row(1, 2, 'USD'), row(4, 87), row(5, 3, 'USD')] : []
    return Response.json({ items })
  }) as typeof fetch
  const pending = collectInteractive(office)
  await tick()
  const started = queries.map(q => q.get('q'))
  rate.resolve(feed('01.01.2031'))
  const result = await pending
  expect(started).toEqual(office.queries)
  expect(queries.every(q => !q.has('currency'))).toBe(true)
  expect(queries.filter(q => q.has('price[from]') || q.has('price[to]')).map(q =>
    [q.get('category_id'), q.get('price[from]'), q.get('price[to]')])).toEqual([['2068', '87', '263']])
  expect(result.candidates.map(c => [c.id, c.price, c.currency])).toEqual([
    ['1', 87.5, 'KGS'], ['2', 262.5, 'KGS'], ['5', 3, 'USD'],
  ])
  expect(result.candidates[0]?.budgetComparison).toEqual({ price: 87.5, currency: 'KGS', priceMin: 87.5, priceMax: 262.5, asOf: '2031-01-01' })
  expect(result.candidates[2]?.budgetComparison).toBeUndefined()
})

test('four rental lanes overlap without fetching future pages; saved alerts retain three slots', async () => {
  let active = 0, peak = 0, calls = 0
  globalThis.fetch = (async input => {
    const q = new URL(String(input)).searchParams
    peak = Math.max(peak, ++active)
    calls++
    const page = Number(q.get('page'))
    const id = 100 * (office.queries.indexOf(q.get('q') ?? '') + 1) + page
    await tick()
    active--
    return Response.json({ items: [row(id, 2)], _meta: { totalCount: 5000 } })
  }) as typeof fetch
  const input = { ...office, budgetCurrency: 'KGS' }
  const result = await collectInteractive(input)
  expect([peak, calls, result.collection.pages, result.candidates.length]).toEqual([4, 24, 24, 24])
  peak = calls = 0
  const saved = await collect(input)
  expect([peak, calls, saved.collection.pages]).toEqual([3, 20, 20])
})

test('one public feed serves independent budgets; stopping a search does not cancel its neighbour', async () => {
  setSystemTime(new Date('2031-01-02T12:00:00Z'))
  const rate = Promise.withResolvers<Response>()
  let calls = 0, categories = 0
  globalThis.fetch = (async input => {
    const url = new URL(String(input))
    if (url.hostname === 'www.nbkr.kg') { calls++; return rate.promise }
    if (url.searchParams.has('category_id')) categories++
    return Response.json({ items: [row(1, 280)] })
  }) as typeof fetch
  const controller = new AbortController()
  const stopped = collectInteractive(office, undefined, controller.signal)
  const other = collectInteractive({ ...office, budgetCurrency: 'EUR' })
  const dollars = kgsBounds('USD', 2, 5)
  controller.abort()
  const caught = stopped.catch(e => e.name)
  await tick()
  const beforeRate = await Promise.race([caught, Promise.resolve('not stopped')])
  rate.resolve(feed('02.01.2031'))
  const result = await other
  expect(beforeRate).toBe('AbortError')
  expect([calls, categories]).toEqual([1, 1])
  expect(result.candidates[0]?.budgetComparison).toMatchObject({ priceMin: 95, priceMax: 285 })
  expect(await dollars).toMatchObject({ priceMin: 175, priceMax: 437.5 })
})

test('failed rates skip only unconvertible offers; retry after five minutes and refresh on Bishkek midnight', async () => {
  const time = (hhmm: string) => setSystemTime(new Date(`2031-01-03T${hhmm}:00Z`))
  time('17:49')
  let rates = 0
  const categoryBounds: (string | null)[] = []
  globalThis.fetch = (async input => {
    const url = new URL(String(input))
    if (url.hostname === 'www.nbkr.kg') {
      if (++rates === 1) return new Response('', { status: 503 })
      return rates === 2 ? feed('03.01.2031') : feed('04.01.2031', '90')
    }
    if (url.searchParams.has('category_id')) categoryBounds.push(url.searchParams.get('price[to]'))
    return Response.json({ items: [row(1, 150), row(2, 3, 'USD')] })
  }) as typeof fetch
  for (const stamp of ['17:49', '17:53']) {
    time(stamp)
    const result = await collectInteractive(office)
    expect(result.candidates.map(c => c.id)).toEqual(['2'])
    expect(result.collection.fxUnavailableSkipped).toBe(1)
  }
  time('17:54')
  expect((await collectInteractive(office)).candidates.map(c => c.id)).toEqual(['1', '2'])
  time('17:59')
  expect(await kgsBounds('USD', null, 3)).toMatchObject({ priceMax: 262.5 })
  time('18:00')
  expect(await kgsBounds('USD', null, 3)).toMatchObject({ priceMax: 270, asOf: '2031-01-04' })
  expect(categoryBounds).toEqual([null, null, '263'])
  expect(rates).toBe(3)
})

test('same-currency keywords and pre-cancelled searches do not request exchange rates', async () => {
  setSystemTime(new Date('2031-01-05T12:00:00Z'))
  const hosts: string[] = []
  globalThis.fetch = (async input => {
    hosts.push(new URL(String(input)).hostname)
    return Response.json({ items: [row(1, 2, 'USD')] })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'ноутбук до 3 долларов', queries: ['ноутбук'] })
  expect(result.candidates.map(c => c.id)).toEqual(['1'])
  await expect(collectInteractive(office, undefined, AbortSignal.abort())).rejects.toHaveProperty('name', 'AbortError')
  expect(hosts).toEqual(['lalafo.kg'])
})
