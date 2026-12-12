import { afterEach, expect, test } from 'bun:test'
import { collect, parseBudget } from './index'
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
