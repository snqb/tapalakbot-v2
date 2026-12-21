import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Executor } from '../agent/execute'
import type { Match, Results, Session } from '../domain'
import { createAdvice } from './index'
import { current } from './research'

const original = globalThis.fetch
const env = ['OPENROUTER_API_KEY', 'OPENROUTER_BASE_URL', 'JEV_BASE_URL'].map(k => [k, process.env[k]] as const)
beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test'
  process.env.OPENROUTER_BASE_URL = 'https://example.test/chat/completions'
  process.env.JEV_BASE_URL = 'https://example.test/systemone'
})
afterEach(() => {
  globalThis.fetch = original
  for (const [key, value] of env) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function fixture(signal?: AbortSignal) {
  const ids = Array.from({ length: 10 }, (_, i) => String(i + 1))
  const spec = { userWant: 'ноутбук', queries: ['ноутбук'] }
  const cards: Match[] = ids.map(id => ({
    id, title: `Модель ${id}`, desc: '', images: [`https://img5.lalafo.com/${id}.jpg`],
    url: `https://lalafo.kg/${id}`, price: 10000, currency: 'KGS',
    decision: { fit: 'direct', condition: 'used', evidence: 'strong', risk: 'none', warnings: [] },
  }))
  const results: Results = { spec, cards, candidates: cards,
    selection: { inputCount: 10, acceptedCount: 10, uncertainCount: 0, rejectedCount: 0 },
    collection: { raw: 10, failedQueries: 0, truncated: false, fxUnavailableSkipped: 0 } }
  const session: Session = { history: [], request: { ...spec, taskId: 't', poolIds: ids, knownIds: ids, shown: [] } }
  const executor = new Executor({ text: 'сравни', session, cached: results, visible: [], signal,
    search: async () => results, progress: () => {}, manage: () => ({ tracks: [] }) })
  return { session, ids, results, executor }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function answer(criteria: Record<string, string>, choice: string) {
  const probabilities = Object.fromEntries(Object.keys(criteria).map(k => [k, Number(k === choice)]))
  return { type: 'choice', choice, confidence: 1, probabilities }
}

test('ten inspections finish out of order; a failed photo stays isolated and JEV owns admission', async () => {
  const { executor, session, ids } = fixture()
  const order = [...ids].reverse()
  let active = 0, peak = 0
  const pairs: string[] = [], completed: string[] = []
  globalThis.fetch = (async (input, init) => {
    const body = JSON.parse(String(init!.body))
    if (String(input).endsWith('completions')) {
      const url = body.messages[0].content[1].image_url.url
      const id = new URL(url).pathname.slice(1, -4)
      peak = Math.max(peak, ++active)
      if (id === '10') await tick()
      await tick()
      active--
      completed.push(id)
      if (id === '8') return new Response('', { status: 503 })
      const observations = [{ kind: 'model', text: `M${id}`, image_index: 0, confidence: 'clear' }]
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ observations, limitations: [] }) } }] })
    }
    for (const card of body.state.listings) pairs.push(`${card.id}:${card['visual-evidence'].observations[0].text}`)
    const choices: Record<string, string> = { fit: 'direct', condition: 'used', evidence: 'strong', risk: 'none' }
    const answers = Object.fromEntries(Object.keys(body.questions).map(key => {
      const [index, kind] = key.slice(1).split('_')
      const { id } = body.state.listings.find((c: {index: number}) => c.index === Number(index))
      return [key, answer(body.questions[key].criteria, id === '6' && kind === 'fit' ? 'no' : choices[kind]!)]
    }))
    return Response.json({ model: 'jev', answers })
  }) as typeof fetch
  const inspect = (listing_ids: string[]) => executor.run('inspect_listings', { listing_ids, focus: 'модель' })
  expect(await inspect(['1', 'foreign'])).toMatchObject({ status: 'invalid' })
  expect(completed).toEqual([])
  const result = await inspect(order) as { status: string; inspections: {listingId: string; status: string}[] }
  expect(peak).toBe(3)
  expect(completed[0]).toBe('9')
  expect(result.status).toBe('ok')
  expect(result.inspections.map(r => r.listingId)).toEqual(order)
  expect(result.inspections[2]?.status).toBe('unavailable')
  expect(pairs.sort()).toEqual(ids.filter(id => id !== '8').map(id => `${id}:M${id}`).sort())
  expect(session.request?.poolIds).toEqual(ids.filter(id => id !== '6'))
  expect(current(session).photos['8']).toBeUndefined()
  await inspect(['10', '8', '4'])
  expect(completed.slice(10)).toEqual(['8'])
})

test('cancelling the turn stops pending photos, prevents queued reads and does not publish partial results', async () => {
  const controller = new AbortController()
  const { session, executor, results, ids } = fixture(controller.signal)
  let started = 0, stopped = 0
  globalThis.fetch = (async (_, init) => new Promise<Response>((_, reject) => {
    started++
    init!.signal!.addEventListener('abort', () => setImmediate(() => { stopped++; reject(init!.signal!.reason) }))
  })) as typeof fetch
  const call = executor.run('inspect_listings', { listing_ids: ids, focus: 'модель' })
  await tick()
  controller.abort()
  await expect(call).rejects.toHaveProperty('name', 'AbortError')
  expect([started, stopped]).toEqual([3, 3])
  expect(session.advice).toBeUndefined()
  expect(executor.results).toBe(results)
})

test('rejected checks stay in proposal order with exactly one listing per verdict', async () => {
  const { executor, results } = fixture()
  const contexts: string[][] = []
  globalThis.fetch = (async (_, init) => {
    const body = JSON.parse(String(init!.body))
    const ids = body.state.listings.map((c: Match) => c.id)
    contexts.push(ids)
    if (ids[0] === '3') await tick()
    const verdict = (ok: boolean) => answer({ supported: '', unsupported: '' }, ok ? 'supported' : 'unsupported')
    return Response.json({ model: 'jev', answers: { c0: verdict(ids[0] !== '3'), c1: verdict(ids[0] !== '1') } })
  }) as typeof fetch
  const recommendations = ['3', '2', '1'].map(listing_id => ({ listing_id, reason: `Модель ${listing_id}`, evidence: [], checks: [`Проверить ${listing_id}`] }))
  const call = executor.run('recommend_results', { recommendations })
  expect(contexts).toEqual([['3'], ['2'], ['1']])
  expect(await call).toMatchObject({ status: 'unsupported', supportedListingIds: ['2'], rejected: [
    { listing_id: '3', target: 'reason', text: 'Модель 3' }, { listing_id: '1', target: 'check', text: 'Проверить 1' },
  ] })
  expect(executor.results).toBe(results)
  expect(results.cards.every(c => !c.recommendation)).toBe(true)
})

test('an invalid typed answer cancels its siblings before grounding can start more paragraphs', async () => {
  const { session } = fixture()
  let started = 0, stopped = 0
  globalThis.fetch = (async (_, init) => {
    if (++started === 2) return Response.json({ model: 'jev', answers: {} })
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => setImmediate(() => { stopped++; reject(init!.signal!.reason) }))
    })
  }) as typeof fetch
  expect(await createAdvice().grounding(session, 'Один\n\nДва\n\nТри\n\nЧетыре')).toEqual({ status: 'unavailable' })
  expect([started, stopped]).toEqual([3, 2])
})
