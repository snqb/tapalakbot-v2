import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createAdvice } from '../advice'
import { imageHash } from '../advice/vision'
import type { Card, Results, Session } from '../domain'
import { interactiveSearch, search } from '../search'
import { review } from './photos'
import { collectInteractive } from '../market'
import { collectAndScreen, screen } from './screen'

const spec = { userWant:'ноутбук с блоком питания', queries:['ноутбук'] }
const url = (i:number) => `https://img5.lalafo.com/${i}.jpg`
function listing(i:number): Card {
  return { id:String(i), title:'Ноутбук', desc:`описание ${i}`, images:[], url:`https://lalafo.kg/${i}`, price:12000, currency:'KGS' }
}
const pool = Array.from({ length:301 }, (_, i) => listing(i))
const original = globalThis.fetch
const environment = ['OPENROUTER_API_KEY','OPENROUTER_BASE_URL','JEV_BASE_URL'].map(k => [k, process.env[k]] as const)
beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test'
  process.env.OPENROUTER_BASE_URL = 'https://example.org/chat/completions'
  process.env.JEV_BASE_URL = 'https://example.org/systemone'
})
afterEach(() => {
  globalThis.fetch = original
  for (const [key,value] of environment) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

type Source = { index:number; id:string; desc:string; 'visual-evidence'?:unknown }
type Batch = { state:{listings:Source[]}; questions:Record<string, {criteria:Record<string,string>; instructions:string}> }
function decisions(batch:Batch, choose:(card:Source, kind:string) => string | undefined) {
  const defaults:Record<string,string> = { fit:'direct', condition:'used', evidence:'strong', risk:'none' }
  const answers: Record<string,unknown> = {}
  for (const [key,q] of Object.entries(batch.questions)) {
    const index = Number(key.slice(1).split('_')[0])
    const source = batch.state.listings.find(c => c.index === index)!
    const kind = key.split('_')[1] ?? 'screen'
    const choice = choose(source, kind) ?? defaults[kind]
    const probabilities = Object.fromEntries(Object.keys(q.criteria).map(k => [k, Number(k === choice)]))
    answers[key] = { type:'choice', choice, confidence:1, probabilities }
  }
  return Response.json({ model:'jev', answers, usage:{cost:0.001} })
}

function vision(text:string) {
  const observations = [{ kind:'model', text, confidence:'clear', image_index:0 }]
  return Response.json({ choices:[{ finish_reason:'stop', message:{content:JSON.stringify({ observations, limitations:[] })} }] })
}

test('semantic queue checks the entire eligible feed, keeps late and ambiguous offers and stays within real payload limits', async () => {
  const seen:string[] = []
  let active = 0, maxActive = 0
  globalThis.fetch = (async (_,init) => {
    const body = String(init!.body)
    const batch: Batch = JSON.parse(body)
    expect(body.length).toBeLessThanOrEqual(30_000)
    expect(batch.state.listings.length).toBeLessThanOrEqual(20)
    maxActive = Math.max(maxActive, ++active)
    await Promise.resolve()
    active--
    return decisions(batch, card => {
      seen.push(card.id)
      expect(card.desc).toBe(`описание ${card.id}`)
      return card.id === '299' ? 'candidate' : card.id === '248' ? 'unclear' : 'different'
    })
  }) as typeof fetch
  const { candidates, ambiguous, reserve } = await screen(spec,pool)
  expect(new Set(seen).size).toBe(pool.length)
  expect(maxActive).toBeLessThanOrEqual(3)
  expect(candidates[0]?.id).toBe('299')
  expect(ambiguous?.id).toBe('248')
  expect(candidates).toContain(ambiguous!)
  expect(candidates.length).toBeLessThan(200)
  expect(reserve!.some(c => candidates.includes(c))).toBe(false)
  expect(seen.length).toBe(pool.length)
})

test('saturated feed still samples the tail and invalid typed keys fail the entire pass', async () => {
  globalThis.fetch = (async (_,init) => decisions(JSON.parse(String(init!.body)), () => 'candidate')) as typeof fetch
  const result = await screen(spec,pool)
  expect(result.candidates).toContain(pool.at(-1)!)
  expect(new Set(result.candidates).size).toBe(200)
  globalThis.fetch = Object.assign(async () => Response.json({model:'jev', answers:{foreign:{}}}), {preconnect:original.preconnect})
  await expect(screen(spec,pool)).rejects.toThrow('foreign')
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  await expect(screen(spec,pool,undefined,controller.signal)).rejects.toThrow('cancelled')
})

test('early screening preserves complete request bodies, costs and reserve through late reordering', async () => {
  const sent: string[] = []
  let streaming = false, active = 0, peak = 0, early = 0
  const now = Math.floor(Date.now() / 1000)
  globalThis.fetch = (async (input, init) => {
    if (String(input).includes('lalafo.kg')) {
      const page = Number(new URL(String(input)).searchParams.get('page'))
      if (streaming && page === 4) {
        await new Promise<void>(resolve => setImmediate(resolve))
        early = sent.length
      }
      const items = Array.from({ length: 100 }, (_, i) => {
        const id = (page - 1) * 100 + i + 1
        return { ...listing(id), category_id: id % 7, created_time: now,
          description: id % 10 === 0 ? 'а'.repeat(9000) : `номер ${id}`,
          is_vip: page <= 3 && i > 50, price: id % 11 === 0 ? 16000 : 12000 }
      })
      return Response.json({ items, _meta: { totalCount: 600 } })
    }
    const body = String(init!.body)
    sent.push(body)
    peak = Math.max(peak, ++active)
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    return decisions(JSON.parse(body), c => Number(c.id) % 3 ? 'candidate' : 'unclear')
  }) as typeof fetch
  const request = { ...spec, priceMax: 15000 }
  const feed = await collectInteractive(request)
  const expected = await screen(feed.spec, feed.candidates)
  const bodies = sent.splice(0)
  streaming = true
  const result = await collectAndScreen(request)
  expect(early).toBeGreaterThan(0)
  expect(peak).toBe(3)
  expect(sent).toEqual(bodies)
  expect(result.shortlist).toEqual(expected)
  expect(result.collection).toEqual(feed.collection)
})

test('an invalid early decision cancels outstanding pages without starting detail checks', async () => {
  let cancelled = 0, detail = 0
  globalThis.fetch = (async (input, init) => {
    if (!String(input).includes('lalafo.kg')) {
      if ('i0_fit' in JSON.parse(String(init!.body)).questions) detail++
      return Response.json({ model: 'jev', answers: { foreign: {} } })
    }
    const page = Number(new URL(String(input)).searchParams.get('page'))
    if (page > 3) return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => { cancelled++; reject(init!.signal!.reason) })
    })
    const items = pool.slice((page - 1) * 100, page * 100)
    return Response.json({ items, _meta: { totalCount: 600 } })
  }) as typeof fetch
  await expect(interactiveSearch(spec)).rejects.toThrow('foreign')
  expect(cancelled).toBeGreaterThan(0)
  expect(detail).toBe(0)
})

test('weak first pass explores additional candidates; only full JEV can admit the missed item', async () => {
  const reviewed = new Set<string>()
  globalThis.fetch = (async (input,init) => {
    if (String(input).includes('lalafo.kg')) {
      const page = Number(new URL(String(input)).searchParams.get('page'))
      const items = pool.slice((page-1)*100,page*100).map(c => ({...c,description:c.desc}))
      return Response.json({items, _meta:{totalCount:pool.length}})
    }
    return decisions(JSON.parse(String(init!.body)), (card,kind) => {
      if (kind === 'screen') return 'different'
      if (kind !== 'fit') return
      reviewed.add(card.id)
      return reviewed.size === 61 ? 'direct' : 'no'
    })
  }) as typeof fetch
  const result = await interactiveSearch(spec)
  expect(result.cards.map(c => c.id)).toEqual([[...reviewed][60]!])
  expect(result.selection).toMatchObject({screenedCount:301,inputCount:120,rejectedCount:119,acceptedCount:1})
  expect(new Set(result.candidates.map(c => c.id))).toEqual(reviewed)
})

test('comparison reads overlap detail decisions, never rejected, placeholder or already complete rows', async () => {
  const source = pool.slice(1, 22).map((card, i) => ({
    ...card, price: i === 0 ? 5 : card.price,
    params: i === 2 ? [{ name: 'ОЗУ', value: '32 ГБ' }] : [],
  }))
  const reads: string[] = []
  let reviewing = 0, overlap = false, active = 0, peak = 0
  globalThis.fetch = (async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/search')) return Response.json({ items: source })
    if (path.includes('/details/')) {
      const id = path.split('/').at(-1)!
      reads.push(id)
      overlap ||= reviewing > 0
      peak = Math.max(peak, ++active)
      await new Promise<void>(resolve => setImmediate(resolve))
      active--
      if (id === '4') return new Response('', { status: 503 })
      return Response.json({ id, params: [{ name: 'ОЗУ', value: id }], price: 1 })
    }
    const batch: Batch = JSON.parse(String(init!.body))
    reviewing++
    if (batch.state.listings[0].index === 0) await new Promise<void>(resolve => setImmediate(resolve))
    reviewing--
    return decisions(batch, (card, kind) => kind === 'fit' && card.id === '2' ? 'no' : undefined)
  }) as typeof fetch
  const result = await interactiveSearch({ ...spec, compareBy: ['ОЗУ'] })
  expect(overlap).toBe(true)
  expect(peak).toBe(4)
  expect(reads.sort()).toEqual(source.slice(3).map(c => c.id).sort())
  expect(result.cards.map(c => c.id)).toEqual(source.slice(2).map(c => c.id))
  expect(result.cards.every(c => c.price === 12000)).toBe(true)
  expect(result.candidates.some(c => c.comparisonParams)).toBe(false)
  expect(result.cards.find(c => c.id === '4')?.comparisonParams).toBeUndefined()
  expect(result.cards.find(c => c.id === '7')?.comparisonParams).toEqual([{ name:'ОЗУ', value:'7' }])
})

test('a later JEV failure cancels and settles in-flight comparison reads', async () => {
  let started = 0, stopped = 0
  globalThis.fetch = (async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/search')) return Response.json({ items: pool.slice(1, 12) })
    if (path.includes('/details/')) {
      started++
      return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => setImmediate(() => {
          stopped++
          reject(init!.signal!.reason)
        }))
      })
    }
    const batch: Batch = JSON.parse(String(init!.body))
    if (!batch.state.listings[0].index) return decisions(batch, () => undefined)
    await new Promise<void>(resolve => setImmediate(resolve))
    return Response.json({ model: 'jev', answers: {} })
  }) as typeof fetch
  await expect(interactiveSearch({ ...spec, compareBy: ['ОЗУ'] })).rejects.toThrow('foreign')
  expect(started).toBeGreaterThan(0)
  expect(stopped).toBe(started)
})

test('photo evidence stays with its own offer, JEV can veto it, and a vision error preserves text selection', async () => {
  const urls:string[] = [], visual:string[] = []
  const source = pool.slice(0,6).map((c,i) => ({ ...c,images:i === 0 ? ['https://foreign.example/1'] : [url(i),url(i+20)] }))
  globalThis.fetch = (async (input, init) => {
    const body = JSON.parse(String(init!.body))
    if (String(input).endsWith('completions')) {
      const [, image, extra] = body.messages[0].content
      expect(extra).toBeUndefined()
      urls.push(image.image_url.url)
      if (image.image_url.url === url(2)) return new Response('', {status:502})
      return vision('Маркировка A123')
    }
    return decisions(body,(card,kind) => {
      if (kind === 'fit' && card['visual-evidence']) {
        visual.push(card.id)
        if (card.id === '1') return 'no'
      }
    })
  }) as typeof fetch
  const result = await review(spec,source,source[5])
  expect(new Set(urls)).toEqual(new Set([url(5),url(1),url(2)]))
  expect(visual.sort()).toEqual(['1','5'])
  expect(result.cards.map(c => c.id)).toEqual(['0','2','3','4','5'])
  expect(result.candidates[1]?.visualEvidence).toMatchObject({listingId:'1',imageHash:imageHash([url(1)])})
  expect(result.cards.at(-1)).toMatchObject({ price:12000,url:source[5]!.url,images:source[5]!.images })
  expect(source[1]?.visualEvidence).toBeUndefined()
  expect(result.selection.photoCount).toBe(2)
})

test('a ready photo can use a free slot before the text backlog drains, with independent answer indices', async () => {
  const cards = pool.slice(0, 24).map((c, i) => i === 0 ? { ...c, images: [url(i)] } : c)
  const evaluated: string[] = []
  let peak = 0, active = 0, textFinished = 0, finishedAtPhoto = -1
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith('completions')) return vision('Надпись на корпусе')
    const batch: Batch = JSON.parse(String(init!.body))
    const rows = batch.state.listings
    evaluated.push(...rows.map(c => c.id))
    peak = Math.max(peak, ++active)
    if (rows.some(c => c['visual-evidence'])) finishedAtPhoto = textFinished
    else {
      await new Promise<void>(resolve => setImmediate(resolve))
      textFinished += rows.length
    }
    active--
    return decisions(batch, (card, kind) => kind === 'fit' && card.id === '0' ? 'no' : undefined)
  }) as typeof fetch
  const result = await review(spec, cards)
  expect(peak).toBe(3)
  expect(finishedAtPhoto).toBeGreaterThanOrEqual(0)
  expect(finishedAtPhoto).toBeLessThan(cards.length - 1)
  expect(evaluated.sort()).toEqual(cards.map(c => c.id).sort())
  expect(result.cards.map(c => c.id)).toEqual(cards.slice(1).map(c => c.id))
  expect(result.selection).toMatchObject({ inputCount: 24, photoCount: 1, rejectedCount: 1 })
})

test('an invalid photo decision aborts outstanding text requests instead of admitting a partial selection', async () => {
  let cancelled = 0
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith('completions')) return vision('Надпись на корпусе')
    const batch: Batch = JSON.parse(String(init!.body))
    if (batch.state.listings.some(c => c['visual-evidence'])) return Response.json({ model: 'jev', answers: {} })
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => { cancelled++; reject(init!.signal!.reason) })
    })
  }) as typeof fetch
  await expect(review(spec, [{ ...listing(1), images: [url(1)] }, listing(2)])).rejects.toThrow('foreign')
  expect(cancelled).toBe(1)
})

test('a failed text batch does not release a queued photo request onto the network', async () => {
  let sent = 0
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith('completions')) return vision('Маркировка')
    sent++
    if (sent === 1) {
      await new Promise<void>(resolve => setImmediate(resolve))
      return new Response('', { status: 503 })
    }
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    })
  }) as typeof fetch
  const cards = pool.slice(0, 24).map((c, i) => i === 0 ? { ...c, images: [url(i)] } : c)
  await expect(review(spec, cards)).rejects.toThrow('503')
  expect(sent).toBe(3)
})

test('manual inspection reuses exactly the first photo, checks the second and invalidates changed URLs', async () => {
  const calls:string[][] = []
  globalThis.fetch = (async (input,init) => {
    const body = JSON.parse(String(init!.body))
    if (!String(input).endsWith('completions')) return decisions(body,()=>undefined)
    calls.push(body.messages[0].content.slice(1).map((part:{image_url:{url:string}})=>part.image_url.url))
    return vision('В кадре разъём')
  }) as typeof fetch
  const card = { ...listing(1),images:[url(1),url(2)] }
  const session:Session = { history:[],request:{...spec,taskId:'t',poolIds:['1'],knownIds:['1'],shown:[]} }
  const result:Results = { ...await review(spec,[card]),spec,collection:{raw:1,truncated:false,failedQueries:0,fxUnavailableSkipped:0} }
  const inspect = (r:Results) => createAdvice().inspectListings(session,r,{listing_ids:['1'],focus:'разъём'})
  const checked = await inspect(result)
  expect(checked.inspections?.[0]).toMatchObject({imageHash:imageHash(card.images),observations:[{image_index:0},{image_index:1}]})
  await inspect(checked.results!)
  await inspect({ ...result,candidates:[{...result.candidates[0]!,images:[url(3)]}] })
  expect(calls).toEqual([[url(1)],[url(2)],[url(3)]])
})

test('background search never fans out to Gemini or the interactive screen', async () => {
  const requests:string[] = []
  globalThis.fetch = (async (input,init) => {
    requests.push(new URL(String(input)).pathname)
    if (String(input).includes('lalafo.kg')) return Response.json({items:[{...listing(1),images:[{original_url:url(1)}]}]})
    return decisions(JSON.parse(String(init!.body)),()=>undefined)
  }) as typeof fetch
  expect((await search(spec)).cards[0]?.images).toEqual([url(1)])
  expect(requests).toEqual(['/api/search/v3/feed/search','/systemone'])
})
