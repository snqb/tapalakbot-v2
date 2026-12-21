import { afterEach, expect, test } from 'bun:test'
import { collect, collectInteractive, parseBudget } from './index'
import { normalize } from './provider'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const row = (id: number, price = 100) => ({ id, title: `item ${id}`, url: `/ad/${id}`, price, currency: 'KGS' })

test('budget parsing preserves product specifications and shared scale', () => {
  expect(parseBudget('телефон 128 GB от 25 до 60 тыс сом')).toMatchObject({ query: 'телефон 128 GB', priceMin: 25000, priceMax: 60000, currency: 'KGS' })
  expect(parseBudget('айфон 13 дешевле 15 000')).toMatchObject({query:'айфон 13',priceMax:15000})
  expect(parseBudget('айфон 13 не дороже 30000 сом')).toMatchObject({query:'айфон 13',priceMax:30000})
  expect(parseBudget('ноутбук до 20 кг').priceMax).toBeUndefined()
  expect(parseBudget('от 100 USD до 200 EUR').mixed).toBe(true)
})
test('source URL validation and original evidence', () => {
  expect(normalize({ ...row(1), url: 'https://evil.example/ad/1' })).toBeUndefined()
  expect(normalize({ ...row(1), description: 'полный текст', city: { name: 'Ош' }, images: [{ original_url: 'https://img.example/original' }] })).toMatchObject({ id: '1', desc: 'полный текст', city: 'Ош', images: ['https://img.example/original'] })
})
test('exclusions and budget precede cap, no implicit city, page progress', async () => {
  const urls: URL[] = []
  globalThis.fetch = (async input => {
    const url = new URL(String(input)); urls.push(url)
    return Response.json({ items: [row(1), row(2, 500), row(3), row(4)], _meta: {} })
  }) as typeof fetch
  const progress: string[] = []
  const result = await collect({ userWant: 'вещь', queries: ['вещь'], priceMax: 200, excludedIds: ['1'] }, t => progress.push(t), { limit: 1 })
  expect(result.candidates.map(c => c.id)).toEqual(['3'])
  expect(result.collection.truncated).toBe(true)
  expect(urls[0]!.searchParams.has('city_id')).toBe(false)
  expect(progress.length).toBeGreaterThan(1)
})
test('all provider failures are not an empty successful search', async () => {
  globalThis.fetch = (async () => new Response('', { status: 503 })) as unknown as typeof fetch
  await expect(collect({ userWant: 'велосипед', queries: ['велосипед'] })).rejects.toThrow('All Lalafo queries failed')
})
test('category rental evidence is explicit and not a unit price', async () => {
  globalThis.fetch = (async () => Response.json({ items: [{ id: 1, url: '/ad/1', description: 'Цена: 50 000 сом в месяц.' }, { id: 2, url: '/ad/2', description: 'Цена: 500 сом за м².' }], _meta: {} })) as unknown as typeof fetch
  const result = await collect({ userWant: 'офис', queries: ['офис'], rentalCategory: 'Аренда офисов', allowRentalLeads: true, priceMax: 60000 })
  expect(result.candidates.map(c => c.id)).toEqual(['1'])
  expect(result.candidates[0]!.budgetTextEvidence).toBe('Цена: 50 000 сом в месяц')
})

test('interactive collection explores past sparse eligible pages and preserves constraints', async () => {
  const urls: URL[] = []
  globalThis.fetch = (async input => {
    const url = new URL(String(input)); urls.push(url)
    const page = Number(url.searchParams.get('page'))
    return Response.json({
      items: Array.from({ length: 100 }, (_, i) => row(page * 100 + i, page === 5 && i === 0 ? 100 : 500)),
      _meta: { totalCount: 600 },
    })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'вещь', queries: ['вещь'], cityId: null, priceMax: 200 })
  expect(result.candidates.map(c => c.id)).toEqual(['500'])
  expect(result.collection.pages).toBe(6)
  expect(urls.every(url => !url.searchParams.has('city_id') && !url.searchParams.has('price[to]'))).toBe(true)
})

test('interactive ranking balances feed rank with freshness and sponsored status', async () => {
  const now = Math.floor(Date.now() / 1000)
  globalThis.fetch = Object.assign(async () => Response.json({ items: [
    { ...row(1), created_time: now - 365 * 86400, is_vip: true },
    { ...row(2), created_time: now - 86400, is_vip: false },
  ], _meta: {} }), { preconnect: originalFetch.preconnect })
  const result = await collectInteractive({ userWant: 'вещь', queries: ['вещь'] })
  expect(result.candidates.map(c => c.id)).toEqual(['2', '1'])
})

test('interactive rental price is remote only on the category lane', async () => {
  const urls: URL[] = []
  globalThis.fetch = (async input => {
    urls.push(new URL(String(input)))
    return Response.json({ items: [row(1), row(2, 500)], _meta: {} })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'офис', queries: ['офис'], rentalCategory: 'Аренда офисов', cityId: 103184, priceMax: 200, excludedIds: ['1'] })
  expect(result.candidates).toEqual([])
  expect(urls.find(url => url.searchParams.has('category_id'))?.searchParams.get('price[to]')).toBe('200')
  expect(urls.find(url => url.searchParams.has('q'))?.searchParams.has('price[to]')).toBe(false)
  expect(urls.every(url => url.searchParams.get('city_id') === '103184')).toBe(true)
  expect(urls.every(url => url.searchParams.get('per-page') === '50')).toBe(true)
})

test('interactive collection reports partial failures and rejects total failure', async () => {
  globalThis.fetch = (async input => new URL(String(input)).searchParams.get('q') === 'bad'
    ? new Response('', { status: 503 })
    : Response.json({ items: [row(1)], _meta: {} })) as typeof fetch
  const result = await collectInteractive({ userWant: 'вещь', queries: ['bad', 'good'] })
  expect(result.candidates.map(c => c.id)).toEqual(['1'])
  expect(result.collection.failedQueries).toBe(1)
  await expect(collectInteractive({ userWant: 'вещь', queries: ['bad'] })).rejects.toThrow('All Lalafo queries failed')
})

test('interactive depth adapts to provider category concentration', async () => {
  const now = Math.floor(Date.now() / 1000)
  let diverse = false
  globalThis.fetch = (async input => {
    const page = Number(new URL(String(input)).searchParams.get('page'))
    return Response.json({
      items: Array.from({ length: 100 }, (_, i) => ({
        ...row((page - 1) * 100 + i + 1), category_id: diverse ? i % 5 + 1 : 1,
        user_id: (page - 1) * 100 + i + 1, created_time: now,
      })),
      _meta: { totalCount: 1200 },
    })
  }) as typeof fetch
  const concentrated = await collectInteractive({ userWant: 'товар', queries: ['товар'] })
  diverse = true
  const mixed = await collectInteractive({ userWant: 'товар', queries: ['товар'] })
  expect(concentrated.candidates.length).toBe(300)
  expect(concentrated.collection.pages).toBe(3)
  expect(mixed.candidates.length).toBe(1000)
  expect(mixed.collection.pages).toBe(10)
})

test('stable prefixes survive a later depth cut and a fresh seller overtaking earlier listings', async () => {
  const now = Math.floor(Date.now() / 1000)
  const prefixes: string[][] = []
  globalThis.fetch = (async input => {
    const page = Number(new URL(String(input)).searchParams.get('page'))
    const items = Array.from({ length: 100 }, (_, i) => ({
      ...row((page - 1) * 100 + i + 1), created_time: now,
      category_id: page <= 3 && i >= 55 ? 2 : 1,
      user_id: page <= 4 && i > 40 ? 1 : page * 100 + i,
      is_vip: page <= 4 && i > 40,
    }))
    return Response.json({ items, _meta: { totalCount: 900 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant:'товар', queries:['товар'] }, undefined, undefined,
    (_, prefix) => prefixes.push(prefix.map(c => c.id)))
  const ids = result.candidates.map(c => c.id)
  expect(result.collection.pages).toBe(5)
  expect(ids).toHaveLength(300)
  expect(ids).toContain('401')
  expect(prefixes.length).toBe(2)
  for (const prefix of prefixes) {
    expect(prefix.length).toBeGreaterThan(20)
    expect(prefix).toEqual(ids.slice(0, prefix.length))
  }
})

test('overlapping query pages do not exhaust a lane with its own new IDs', async () => {
  const now = Math.floor(Date.now() / 1000)
  globalThis.fetch = (async input => {
    const url = new URL(String(input)), page = Number(url.searchParams.get('page'))
    const second = url.searchParams.get('q') === 'second'
    return Response.json({
      items: Array.from({ length: 100 }, (_, i) => ({
        ...row((page - 1) * 100 + i + 1 + (second && page >= 4 ? 5000 : 0)),
        category_id: i % 5, created_time: now,
      })),
      _meta: { totalCount: 500 },
    })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'товар', queries: ['first', 'second'] })
  expect(result.candidates.some(card => card.id === '5301')).toBe(true)
})

test('category distribution drift drives deeper retrieval', async () => {
  const now = Math.floor(Date.now() / 1000)
  globalThis.fetch = (async input => {
    const page = Number(new URL(String(input)).searchParams.get('page'))
    return Response.json({
      items: Array.from({ length: 100 }, (_, i) => ({
        ...row((page - 1) * 100 + i + 1), category_id: page === 1 ? 10 : 20,
        created_time: now,
      })),
      _meta: { totalCount: 1000 },
    })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'товар', queries: ['товар'] })
  expect(result.candidates.length).toBe(1000)
  expect(result.collection.pages).toBe(10)
})

test('overlapped pages use source order for duplicate IDs even when the later price arrives first', async () => {
  const release = Promise.withResolvers<void>()
  const pages: number[] = []
  globalThis.fetch = (async input => {
    const page = Number(new URL(String(input)).searchParams.get('page'))
    pages.push(page)
    if (page === 2) {
      await Promise.resolve()
      if (!pages.includes(3)) throw new Error('No overlapping page')
      await release.promise
    }
    if (page === 3) release.resolve()
    const items = page === 1 ? [row(1)] : page === 2 ? [row(2, 150)] : [row(2, 300), row(3)]
    return Response.json({ items, _meta: { totalCount: 300 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'товар', queries: ['товар'], priceMax: 200 })
  expect(pages).toEqual([1, 2, 3])
  expect(result.candidates.map(c => [c.id, c.price])).toEqual([['1', 100], ['2', 150], ['3', 100]])
})

test('a gap or repeated page discards later offers and cancels unused reads', async () => {
  for (const failed of [false, true]) {
    let cancelled = false
    globalThis.fetch = (async (input, init) => {
      const page = Number(new URL(String(input)).searchParams.get('page'))
      if (page === 4) return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => { cancelled = true; reject(init!.signal!.reason) })
      })
      if (page === 2 && failed) return new Response('', { status: 503 })
      return Response.json({ items: [row(page === 2 ? 1 : page)], _meta: { totalCount: 400 } })
    }) as typeof fetch
    const result = await collectInteractive({ userWant: 'товар', queries: ['товар'] })
    expect(result.candidates.map(c => c.id)).toEqual(['1'])
    expect(result.collection).toMatchObject({ pages: 2, raw: 1, failedQueries: Number(failed), truncated: !failed })
    expect(cancelled).toBe(true)
  }
})

test('two deep keyword feeds stay within four in flight and 24 total, preserving late matches', async () => {
  const requests = new Set<string>()
  let active = 0, peak = 0
  globalThis.fetch = (async input => {
    const url = new URL(String(input))
    const page = Number(url.searchParams.get('page'))
    requests.add(url.href)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    const id = page + (url.searchParams.get('q') === 'second' ? 100 : 0)
    return Response.json({ items: [row(id, page === 12 ? 100 : 500)], _meta: { totalCount: 10000 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant: 'товар', queries: ['first', 'second'], priceMax: 200 })
  expect(peak).toBeLessThanOrEqual(4)
  expect(requests.size).toBe(24)
  expect(result.collection).toMatchObject({ pages: 24, truncated: true })
  expect(result.candidates.map(c => c.id)).toEqual(['12', '112'])
})

test('one remaining query uses four slots while retaining complete source evidence', async () => {
  let active = 0, peak = 0
  globalThis.fetch = (async input => {
    const query = new URL(String(input)).searchParams
    const page = Number(query.get('page'))
    if (query.get('q') === 'short') return Response.json({ items: [], _meta: { totalCount: 0 } })
    peak = Math.max(peak, ++active)
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    const item = { ...row(page), description: 'описание'.repeat(200), images: [{ original_url:'https://img5.lalafo.com/1.jpg' }],
      params: [{ name:'ОЗУ', value:'16 ГБ' }] }
    return Response.json({ items:[item], _meta:{ totalCount:1200 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant:'ноутбук', queries:['short','long'] })
  expect(peak).toBe(4)
  expect(result.collection.pages).toBe(13)
  expect(result.candidates[0]).toMatchObject({ id:'1', desc:'описание'.repeat(200),
    params:[{ name:'ОЗУ', value:'16 ГБ' }], images:['https://img5.lalafo.com/1.jpg'] })
  expect(result.candidates.at(-1)?.id).toBe('12')
})

test('three queries advance independent reads but commit in order and keep the last page after a gap', async () => {
  const seen = new Set<string>()
  let calls = 0, peak = 0, active = 0, ahead = false
  globalThis.fetch = (async input => {
    const params = new URL(String(input)).searchParams
    const lane = params.get('q')!, page = Number(params.get('page'))
    seen.add(`${lane}:${page}`)
    calls++
    peak = Math.max(peak, ++active)
    if (lane === 'a' && page === 2) {
      await new Promise<void>(resolve => setImmediate(resolve))
      ahead = seen.has('b:3')
    }
    active--
    if (lane === 'c' && page === 4) return new Response('', { status:503 })
    const id = lane === 'b' && page === 3 ? 2 : lane.charCodeAt(0) * 100 + page
    const item = lane === 'a' && page === 2 ? row(2, 101) : row(id)
    return Response.json({ items:[item], _meta:{totalCount:5000} })
  }) as typeof fetch
  const result = await collectInteractive({ userWant:'товар', queries:['a','b','c'] })
  expect(ahead).toBe(true)
  expect(peak).toBeLessThanOrEqual(4)
  expect(calls).toBe(24)
  expect(seen.size).toBe(24)
  expect(seen.has('c:5')).toBe(false)
  expect(result.collection).toMatchObject({ pages:24, failedQueries:1, truncated:true })
  expect(result.candidates.find(c => c.id === '2')?.price).toBe(101)
  expect(result.candidates.some(c => c.id === '9810')).toBe(true)
})

test('a late gap cannot spend the last request needed by a surviving query', async () => {
  const calls: string[] = []
  globalThis.fetch = (async input => {
    const query = new URL(String(input)).searchParams
    const lane = query.get('q')!, page = Number(query.get('page'))
    calls.push(`${lane}:${page}`)
    if (lane === 'b' && page === 7) return new Response('', { status: 503 })
    const items = [row(lane.charCodeAt(0) * 100 + page)]
    return Response.json({ items, _meta:{ totalCount:lane === 'c' ? 500 : 5000 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant:'товар', queries:['a','b','c'] })
  expect(calls).toHaveLength(24)
  expect(calls).not.toContain('b:8')
  expect(result.candidates.some(c => c.id === '9712')).toBe(true)
})

test('a discarded read still occupies its slot after two queries stop', async () => {
  let active = 0, peak = 0, cancelled = false
  globalThis.fetch = (async (input, init) => {
    const query = new URL(String(input)).searchParams
    const lane = query.get('q')!, page = Number(query.get('page'))
    peak = Math.max(peak, ++active)
    if (lane === 'b' && page === 3) return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => { cancelled = true; reject(init!.signal!.reason) })
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    if (lane === 'b' && page === 2) return new Response('', { status: 503 })
    const items = [row(lane.charCodeAt(0) * 100 + page)]
    return Response.json({ items, _meta:{ totalCount:lane === 'c' ? 100 : 5000 } })
  }) as typeof fetch
  const result = await collectInteractive({ userWant:'товар', queries:['a','b','c'] })
  expect(peak).toBe(4)
  expect(cancelled).toBe(true)
  expect(result.collection).toMatchObject({ pages:15, failedQueries:1 })
  expect(result.candidates.some(c => c.id === '9712')).toBe(true)
})
