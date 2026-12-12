import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { owner, type Match, type Results, type Spec } from '../domain'
import { Monitor } from './index'

const user = owner(201, 201)
const makeCard = (id: string, fit: 'direct' | 'possible' = 'direct'): Match => ({
  id, title: id, desc: '', url: 'https://example.com', images: [],
  decision: { fit, condition: '', evidence: '', risk: '', warnings: [] },
})
const makeResult = (spec: Spec, all: Match[]): Results => {
  const cards = all.filter(c => !spec.excludedIds?.includes(c.id))
  return { spec, cards, candidates: cards, selection: { inputCount: cards.length, acceptedCount: cards.length, uncertainCount: 0, rejectedCount: 0 }, collection: { raw: cards.length, failedQueries: 0, truncated: false, fxUnavailableSkipped: 0 } }
}
const create = { action: 'create' as const, userWant: 'phone', queries: ['phone'] }

describe('monitor direct-only selection', () => {
  test('filters before the cap, backfills, persists and relaxes without duplicates', async () => {
    const db = new Database(':memory:')
    const all = [makeCard('seed'), makeCard('possible', 'possible'), ...Array.from({ length: 6 }, (_, i) => makeCard(`direct${i}`))]
    const batches: string[][] = [], exclusions: string[][] = []
    const search = async (s: Spec) => { exclusions.push(s.excludedIds ?? []); return makeResult(s, all) }
    const notify = async (_o: unknown, _t: unknown, cards: Match[]) => { batches.push(cards.map(c => c.id)); return 1 }
    let monitor = new Monitor(db, search, notify, () => false)
    const id = monitor.manage(user, { ...create, directOnly: true, seedIds: ['seed'] }).track!.id
    expect(monitor.manage(user, { action: 'list' }).tracks[0]!.lastCheckedAt).toBeUndefined()
    await monitor.tick()
    expect(batches).toEqual([['direct0', 'direct1', 'direct2', 'direct3', 'direct4']])
    const checked = monitor.manage(user, { action: 'list' }).tracks[0]!.lastCheckedAt!
    expect(checked).toBeGreaterThan(0)
    await monitor.tick()
    expect(exclusions).toHaveLength(1)
    expect(batches).toHaveLength(1)
    db.run("UPDATE user_tracks SET last_checked_at=datetime('now','-1 day')")
    await monitor.tick()
    expect(batches[1]).toEqual(['direct5'])
    expect(exclusions[1]).toContain('possible')
    await monitor.tick()
    expect(batches).toHaveLength(2)
    monitor.manage(user, { action: 'update', id, minutes: 1440 })
    monitor = new Monitor(db, search, notify, () => false)
    expect(monitor.manage(user, { action: 'list' }).tracks[0]!.directOnly).toBe(true)
    expect(monitor.manage(user, { action: 'list' }).tracks[0]!.lastCheckedAt).toBeGreaterThanOrEqual(checked)
    monitor.manage(user, { action: 'update', id, directOnly: false })
    await monitor.tick()
    expect(batches[2]).toEqual(['possible'])
    expect(exclusions[2]).toContain('seed')
    await monitor.tick()
    expect(batches).toHaveLength(3)
    db.close()
  })

  test('strict edit during search discards stale results and reschedules', async () => {
    const db = new Database(':memory:')
    const gate = Promise.withResolvers<Results>()
    let pendingSpec!: Spec
    let first = true
    const sent: string[][] = []
    const monitor = new Monitor(db, async s => {
      if (first) { first = false; pendingSpec = s; return await gate.promise }
      return makeResult(s, [makeCard('maybe', 'possible'), makeCard('yes')])
    }, async (_o, _t, cards) => { sent.push(cards.map(c => c.id)); return 1 }, () => false)
    const id = monitor.manage(user, create).track!.id
    const tick = monitor.tick()
    monitor.manage(user, { action: 'update', id, directOnly: true })
    gate.resolve(makeResult(pendingSpec, [makeCard('maybe', 'possible')]))
    await tick
    expect(sent).toEqual([])
    expect(monitor.manage(user, { action: 'list' }).tracks[0]!.lastCheckedAt).toBeUndefined()
    await monitor.tick()
    expect(sent).toEqual([['yes']])
    db.close()
  })

  test('successful in-flight delivery stays seen after relaxing the filter', async () => {
    const db = new Database(':memory:')
    const gate = Promise.withResolvers<number>()
    const batches: string[][] = []
    let first = true
    const monitor = new Monitor(db, async s => makeResult(s, [makeCard('yes'), makeCard('maybe', 'possible')]), async (_o, _t, cards) => {
      batches.push(cards.map(c => c.id))
      if (first) { first = false; return await gate.promise }
      return 2
    }, () => false)
    const id = monitor.manage(user, { ...create, directOnly: true }).track!.id
    const tick = monitor.tick()
    await Promise.resolve()
    monitor.manage(user, { action: 'update', id, directOnly: false })
    gate.resolve(1)
    await tick
    await monitor.tick()
    expect(batches).toEqual([['yes'], ['maybe']])
    db.close()
  })
})
