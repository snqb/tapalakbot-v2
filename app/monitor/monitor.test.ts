import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { owner, type Match, type Results, type Spec } from '../domain'
import { Monitor } from './index'

const user = owner(101, 101)
const card = (id: string): Match => ({ id, title: id, desc: '', url: 'https://example.com', images: [], decision: { fit: 'direct', condition: '', evidence: '', risk: '', warnings: [] } })
const result = (spec: Spec, cards: Match[]): Results => ({ spec, cards, candidates: cards, selection: { inputCount: cards.length, acceptedCount: cards.length, uncertainCount: 0, rejectedCount: 0 }, collection: { raw: cards.length, failedQueries: 0, truncated: false, fxUnavailableSkipped: 0 } })
const create = { action: 'create' as const, userWant: 'телефон', queries: ['телефон'] }

describe('monitor', () => {
  test('migrates legacy provenance and clears only unknown and rejected after filter edit', () => {
    const db = new Database(':memory:')
    db.run(`CREATE TABLE user_tracks (id INTEGER PRIMARY KEY, user_id TEXT, title TEXT, queries TEXT, price_min INTEGER, price_max INTEGER, city_id INTEGER, enabled INTEGER, created_at TEXT, last_checked_at TEXT, notify_count INTEGER)`)
    db.run(`CREATE TABLE track_seen_items (id INTEGER PRIMARY KEY, track_id INTEGER, item_id INTEGER, UNIQUE(track_id,item_id))`)
    db.run(`INSERT INTO user_tracks VALUES (1,'tg-101','phone','["phone"]',NULL,NULL,NULL,1,datetime('now'),NULL,0)`)
    db.run('INSERT INTO track_seen_items (track_id,item_id) VALUES (1,10)')
    const monitor = new Monitor(db, async s => result(s, []), async () => 1, () => false)
    db.run(`UPDATE user_tracks SET excluded_ids='[123 "456" 789]'`)
    expect(monitor.manage(user,{action:'list'}).tracks[0]?.excludedIds).toEqual(['123','456','789'])
    expect(db.query<{ rejected: number }, []>('SELECT rejected FROM track_seen_items').get()!.rejected).toBe(-1)
    db.run('INSERT INTO track_seen_items (track_id,item_id,rejected) VALUES (1,11,0),(1,12,1)')
    expect(monitor.manage(user, { action: 'update', id: 1, userWant: 'new phone' }).error).toBeUndefined()
    expect(db.query<{ item_id: number }, []>('SELECT item_id FROM track_seen_items').all().map(x => x.item_id)).toEqual([11])
    db.close()
  })
  test('ownership, limits, and confirmed maximum batch', async () => {
    const db = new Database(':memory:')
    let confirmed = false, delivered = 0
    const monitor = new Monitor(db, async s => result(s, Array.from({ length: 7 }, (_, i) => card(String(i + 1)))), async (_o, _t, cards) => { delivered = cards.length; return confirmed ? 42 : undefined }, () => false)
    const created = monitor.manage(user, { ...create, seedIds: ['1'] }).track!
    expect(monitor.manage(user, create).error).toBeTruthy()
    expect(monitor.manage(owner(102, 102), { action: 'pause', id: created.id }).error).toBeTruthy()
    await monitor.tick()
    expect(delivered).toBe(5)
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM track_seen_items WHERE rejected=0').get()!.n).toBe(1)
    confirmed = true
    await monitor.tick()
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM track_seen_items WHERE rejected=0').get()!.n).toBe(6)
    db.close()
  })
  test('pause during search prevents notification and allows recovery', async () => {
    const db = new Database(':memory:')
    let calls = 0, saved!: Spec
    const gate = Promise.withResolvers<Results>()
    const monitor = new Monitor(db, s => { saved = s; return gate.promise }, async () => { calls++; return 1 }, () => false)
    const id = monitor.manage(user, create).track!.id
    const running = monitor.tick()
    monitor.manage(user, { action: 'pause', id })
    gate.resolve(result(saved, [card('1')]))
    await running
    expect(calls).toBe(0)
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM track_seen_items').get()!.n).toBe(0)
    db.close()
  })
  test('expired Pro limits new subscriptions without changing their saved intervals', async () => {
    const db = new Database(':memory:')
    let premium = true
    const notified: number[] = []
    const monitor = new Monitor(db, async s => result(s, [card('20')]), async (_o, t) => { notified.push(t.id); return 1 }, () => premium)
    expect(monitor.manage(user, { ...create, minutes:43201 }).error).toBeTruthy()
    const first = monitor.manage(user, { ...create, minutes: 15 }).track!
    const second = monitor.manage(owner(101, -200), { ...create, minutes: 15 }).track!
    premium = false
    await monitor.tick()
    expect(notified).toEqual([first.id])
    expect(monitor.manage(user, { action: 'list' }).tracks[0]).toMatchObject({ minutes: 15, effectiveMinutes: 1440, effectiveEnabled: true })
    expect(monitor.manage(owner(101, -200), { action: 'list' }).tracks[0]).toMatchObject({ minutes: 15, effectiveMinutes: 1440, effectiveEnabled: false })
    expect(monitor.manage(owner(101, -200), { action: 'list' }).tracks[0]!.minutes).toBe(15)
    db.run("UPDATE user_tracks SET last_checked_at=datetime('now','-1 hour') WHERE id=?", [first.id])
    await monitor.tick()
    expect(notified).toEqual([first.id])
    premium = true
    await monitor.tick()
    expect(notified).toEqual([first.id, second.id])
    db.close()
  })
  test('manual scan requires token and is single flight', async () => {
    const db = new Database(':memory:')
    const gate = Promise.withResolvers<Response>()
    let first = true, searches = 0
    const oldFetch = globalThis.fetch
    globalThis.fetch = ((input: string | URL | Request) => {
      const url = new URL(String(input))
      expect(url.searchParams.get('per-page')).toBe('40')
      if (first) { first = false; return gate.promise }
      return Promise.resolve(Response.json({ items: [] }))
    }) as typeof fetch
    const monitor = new Monitor(db, async s => { searches++; return result(s, []) }, async () => 1, () => false)
    const prior = process.env.MONITOR_ADMIN_TOKEN
    try {
      process.env.MONITOR_ADMIN_TOKEN = 'test-secret'
      const request = (token?: string) => new Request('http://localhost/scan', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} })
      expect((await monitor.handle(request())).status).toBe(403)
      const running = monitor.scan()
      expect((await monitor.handle(request('test-secret'))).status).toBe(409)
      gate.resolve(Response.json({ items: [] }))
      await running
      expect(searches).toBe(0)
      db.run('UPDATE monitor_categories SET enabled=0')
      expect((await monitor.handle(request('test-secret'))).status).toBe(202)
    } finally {
      globalThis.fetch = oldFetch
      if (prior === undefined) delete process.env.MONITOR_ADMIN_TOKEN; else process.env.MONITOR_ADMIN_TOKEN = prior
      db.close()
    }
  })
  test('semantic changes clear rental category and stop returns disabled', () => {
    const db = new Database(':memory:')
    const monitor = new Monitor(db, async s => result(s, []), async () => 1, () => false)
    const id = monitor.manage(user, { ...create, rentalCategory: 'Аренда офисов' }).track!.id
    expect(monitor.manage(user, { action: 'update', id, userWant: 'другой товар' }).track!.rentalCategory).toBeNull()
    expect(monitor.manage(user, { action: 'stop', id }).track!.enabled).toBe(false)
    db.close()
  })
  test('currency-specific history never mixes unknown, USD and KGS', async () => {
    const db = new Database(':memory:')
    const monitor = new Monitor(db, async s => result(s, []), async () => 1, () => false)
    db.run("INSERT INTO monitor_items (id,category_id,title,current_price,currency) VALUES (1,1,'test',100,'KGS'),(2,1,'usd',10,'USD')")
    db.run("INSERT INTO monitor_snapshots (item_id,price,currency) VALUES (1,100,'KGS'),(1,20,'USD'),(1,500,NULL)")
    const history = await (await monitor.handle(new Request('http://localhost/prices/category/1'))).json() as { history: { avg_price: number; currency: string }[] }
    expect(history.history).toMatchObject([{ avg_price: 100, currency: 'KGS' }])
    const item = await (await monitor.handle(new Request('http://localhost/prices/history/1'))).json() as { history: { currency: string | null }[] }
    expect(item.history.map(x => x.currency)).toEqual(['KGS', 'USD', null])
    db.close()
  })
})
