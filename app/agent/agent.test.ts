import { describe, expect, test } from 'bun:test'
import type { Match, Results, Session, Spec, TrackCommand, TurnContext } from '../domain'
import { Executor } from './execute'
import { resolveBudget } from './budget'
import { safePreview, safeSellerData } from './state'
import { turn } from './index'
import { citations } from './citations'

const card: Match = { id: 'a', title: 'Ноутбук 15000 сом https://lalafo.kg/a', desc: '', url: 'https://lalafo.kg/a', images: [],
  decision: { fit: 'direct', condition: 'used', evidence: 'продавец просит 15000 сом', risk: '', warnings: [] } }
const spec: Spec = { userWant: 'ноутбук до 500 долларов', queries: ['ноутбук'], priceMax: 500, budgetCurrency: 'USD' }
function fixture() {
  const session: Session = { history: [], request: { ...spec, taskId: 't', poolIds: ['a'], knownIds: ['a'], shown: [{ id: 'a', number: 1, title: card.title }] } }
  const results: Results = { spec, cards: [card], candidates: [card], selection: { inputCount: 1, acceptedCount: 1, uncertainCount: 0, rejectedCount: 0 },
    collection: { raw: 1, failedQueries: 0, truncated: false, fxUnavailableSkipped: 0 } }
  const ctx: TurnContext = { text: 'до 300', session, visible: [{ ...card, number: 1 }], cached: results,
    progress: () => {}, search: async () => results, manage: () => ({ tracks: [] }) }
  return { ctx, results }
}

describe('agent boundaries', () => {
  test('budget follow-up keeps currency and ignores quoted seller amounts', () => {
    expect(resolveBudget('до 300', spec, { price_max: 300 })).toMatchObject({ priceMax: 300, budgetCurrency: 'USD' })
    expect(resolveBudget('дешевле 15 000 сом', spec, {})).toMatchObject({ priceMax:15000, budgetCurrency:'KGS' })
    expect(resolveBudget('продавец указал 15000 сом', spec, {})).toMatchObject({ priceMax: 500, budgetCurrency: 'USD' })
    expect(resolveBudget('от 100 долларов до 200 сом', spec, {})).toHaveProperty('clarification')
  })
  test('seller preview never forwards prices or links', () => {
    const view = JSON.stringify(safePreview(fixture().results))
    expect(view).not.toContain('15000')
    expect(view).not.toContain('lalafo.kg')
    expect(safeSellerData({ currency: 'KGS', value: 15000 })).toBeUndefined()
  })
  test('rejection uses confirmed visible numbers and literal current quote', async () => {
    const { ctx } = fixture()
    ctx.text = 'номер 1 не подходит'
    ctx.visible = []
    const executor = new Executor(ctx)
    expect(await executor.run('reject_results', { quote: ctx.text, numbers: [1] })).toMatchObject({ status: 'invalid' })
    expect(ctx.session.request?.excludedIds).toBeUndefined()
    ctx.visible = [{ ...card, number: 1 }]
    expect(await executor.run('reject_results', { quote: 'не подходит', numbers: [1] })).toMatchObject({ status: 'recorded' })
    expect(ctx.session.request?.excludedIds).toEqual(['a'])
  })
  test('changing another owned tracker cannot overwrite the current task', async () => {
    const { ctx } = fixture()
    ctx.session.request!.trackingId = 1
    const other = { id: 2, enabled: true, minutes: 1440, userWant: 'велосипед', queries: ['велосипед'], priceMax: 10000, budgetCurrency: 'KGS' }
    let command: TrackCommand | undefined
    ctx.manage = cmd => {
      if (cmd.action === 'list') return { tracks: [other] }
      command = cmd
      return { tracks: [other], track: other }
    }
    ctx.text = 'проверяй подписку 2 раз в день'
    await new Executor(ctx).run('tracking', { action: 'update', id: 2, minutes: 1440 })
    expect(command?.userWant).toBe('велосипед')
    expect(command?.priceMax).toBe(10000)
    expect(ctx.session.request?.userWant).toBe(spec.userWant)
    expect(ctx.session.request?.trackingId).toBe(1)
  })
  test('updating a linked watch changes the budget without narrowing the interactive catalog', async () => {
    const { ctx } = fixture()
    ctx.session.request!.trackingId = 8
    const track = { ...spec, id: 8, enabled: true, minutes: 60, directOnly: true, lastCheckedAt: 1234, revision: 3, priceMax: 17000 }
    ctx.manage = () => ({ tracks: [track], track })
    await new Executor(ctx).run('tracking', { action: 'update', id: 8, price_max: 17000 })
    expect(ctx.session.request).toMatchObject({ trackingId: 8, priceMax: 17000 })
    expect(ctx.session.request).not.toHaveProperty('directOnly')
    expect(ctx.session.request).not.toHaveProperty('lastCheckedAt')
  })
  test('confirmed stop unlinks the current task', async () => {
    const { ctx } = fixture()
    ctx.session.request!.trackingId = 1
    ctx.manage = () => ({ tracks: [], track: { ...spec, id: 1, enabled: true, minutes: 1440 } })
    await new Executor(ctx).run('tracking', { action: 'stop', id: 1 })
    expect(ctx.session.request?.trackingId).toBeUndefined()
    expect(ctx.session.request?.trackingEnabled).toBe(false)
  })
  test('a new research task keeps its own evidence when followed by a fresh search', async () => {
    const {ctx} = fixture()
    const executor = new Executor(ctx)
    executor.advice.research = async session => {
      session.advice = {taskId:session.request!.taskId,photos:{},sources:[{id:'r1',title:'Guide',url:'https://example.org/guide',text:'Evidence.'}]}
      return {status:'ok'}
    }
    await executor.run('research',{new_request:true,user_want:'ноутбук',query:'обзор'})
    const task = ctx.session.request!.taskId
    expect(task).not.toBe('t')
    await executor.run('search',{user_want:'ноутбук',queries:['ноутбук'],new_request:true,continue_after_search:true})
    expect(ctx.session.request!.taskId).toBe(task)
    expect(citations(ctx.session,'[[r1]]',new Set())[0]?.quote).toBe('Evidence.')
  })
  test('citations use only exact owned research excerpts', () => {
    const { ctx } = fixture()
    ctx.session.advice = { taskId: 't', sources: [{ id: 'r1', title: 'Документация', url: 'https://example.org/manual', text: 'Точный источник.' }], photos: {} }
    expect(citations(ctx.session, '[[r1]]', new Set())).toEqual([{ title: 'Документация', url: 'https://example.org/manual', quote: 'Точный источник.' }])
    expect(citations(ctx.session, '[[r2]]', new Set())).toEqual([])
  })
  test('terminal search keeps full pool without inventing displayed rows', async () => {
    const { ctx, results } = fixture()
    ctx.session.request = undefined
    ctx.text = 'ноутбук до 500 долларов'
    let searched: Spec | undefined
    ctx.search = async value => { searched = value; return results }
    const executor = new Executor(ctx)
    await executor.run('search', { user_want: 'invented', queries: ['ноутбук'], new_request: true })
    expect(executor.terminal).toBe(true)
    expect(searched?.userWant).toBe(ctx.text)
    expect(searched?.allowRentalLeads).toBe(false)
    expect(executor.results).toBe(results)
    expect((ctx.session as Session).request?.userWant).toBe(ctx.text)
    expect((ctx.session as Session).request?.shown).toEqual([])
  })
  test('chat SSE catalog finishes without a second writer call', async () => {
    const { ctx } = fixture()
    ctx.session.request = undefined
    ctx.text = 'ноутбук до 500 долларов'
    const priorFetch = globalThis.fetch, oldKey = process.env.OPENROUTER_API_KEY, oldUrl = process.env.OPENROUTER_BASE_URL
    let calls = 0, endpoint = '', body: Record<string, unknown> = {}
    process.env.OPENROUTER_API_KEY = 'test'
    process.env.OPENROUTER_BASE_URL = 'https://example.test/api/v1/chat/completions'
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls++
      endpoint = String(input)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      const chunk = { id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test',
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: {
          name: 'search', arguments: JSON.stringify({ user_want: 'ноутбук до 500 долларов', queries: ['ноутбук'], new_request: true }) } }] }, finish_reason: null }] }
      const end = { id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch
    try {
      const reply = await turn(ctx)
      expect(reply.results?.cards[0]?.id).toBe('a')
      expect(calls).toBe(1)
      expect(endpoint).toBe('https://example.test/api/v1/chat/completions')
      expect(body.model).toBe('google/gemini-3.5-flash')
      expect(body.stream).toBe(true)
    } finally {
      globalThis.fetch = priorFetch
      if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = oldKey
      if (oldUrl === undefined) delete process.env.OPENROUTER_BASE_URL
      else process.env.OPENROUTER_BASE_URL = oldUrl
    }
  })
  test('a failed writer never replaces a verified compound search with unverified prose',async () => {
    const {ctx} = fixture()
    const key = process.env.OPENROUTER_API_KEY, original = globalThis.fetch
    process.env.OPENROUTER_API_KEY = 'test'
    let n = 0
    globalThis.fetch = Object.assign(async () => {
      if (++n > 1) return new Response('',{status:503})
      const args = { user_want:'ноутбук',queries:['ноутбук'],new_request:false,continue_after_search:true }
      const stream = (delta:object,finish_reason:string|null) => 'data: ' + JSON.stringify({id:'x',object:'chat.completion.chunk',
        created:1,model:'test',choices:[{index:0,delta,finish_reason}]}) + '\n\n'
      const tool = {index:0,id:'search',type:'function',function:{name:'search',arguments:JSON.stringify(args)}}
      return new Response(stream({tool_calls:[tool]},null)+stream({},'tool_calls')+'data: [DONE]\n\n',
        {headers:{'content-type':'text/event-stream'}})
    },{preconnect:original.preconnect})
    try {
      const reply = await turn(ctx)
      expect(n).toBe(2)
      expect(reply.results?.cards[0]?.id).toBe('a')
      expect(reply.text).toContain('без рекомендации')
      expect(ctx.session.request?.shown).toEqual([])
    } finally {
      globalThis.fetch = original
      if (key === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = key
    }
  })
  test('budget-only changes preserve model, variants, exclusions and topic request, even after no matches', async () => {
    const {ctx,results} = fixture()
    const product = {userWant:'айфон 13',queries:['iPhone 13','айфон 13'],cityId:103185,excludedIds:['5']}
    Object.assign(ctx.session.request!,product,{priceMax:30000,budgetCurrency:'KGS'})
    ctx.search = async spec => ({...results,spec,candidates:[],cards:[]})
    for (const [text, priceMax] of [['а теперь до 1 сома',1],['убери ограничение по цене',null]] as const) {
      ctx.text = text
      const executor = new Executor(ctx)
      await executor.run('refine_budget',{price_max:priceMax,clear_budget:priceMax===null})
      expect(executor.terminal).toBe(true)
      expect(ctx.session.request).toMatchObject({...product,priceMax,taskId:'t',shown:[]})
    }
  })
  test('rejected research prose yields the owned excerpt, never the claim or cached listings', async () => {
    const {ctx} = fixture()
    ctx.session.advice = {taskId:'t',photos:{},sources:[{id:'r1',title:'Guide',url:'https://example.org/doc',text:'Проверьте маркировку.'}]}
    const key = process.env.OPENROUTER_API_KEY, original = globalThis.fetch
    process.env.OPENROUTER_API_KEY = 'test'
    let round = 0
    globalThis.fetch = Object.assign(async (_url:unknown,init?:RequestInit) => {
      if (JSON.parse(String(init?.body)).questions) return Response.json({
        model:'test',answers:{c0:{type:'choice',choice:'unsupported',confidence:1,probabilities:{supported:0,unsupported:1}}},
      })
      const strategy = {summary:'Проверка',evidence:['r1e1'],checks:[],unknowns:[]}
      const tool = {index:0,id:'strategy',type:'function',function:{name:'purchase_strategy',arguments:JSON.stringify(strategy)}}
      const delta = round++ === 0 ? {tool_calls:[tool]} : {content:'Срок службы — сто лет. [[r1]]'}
      const data = JSON.stringify({id:'x',object:'chat.completion.chunk',created:1,model:'test',
        choices:[{index:0,delta,finish_reason:round === 1 ? 'tool_calls' : 'stop'}]})
      return new Response(`data: ${data}\n\ndata: [DONE]\n\n`, {headers:{'content-type':'text/event-stream'}})
    },{preconnect:original.preconnect})
    try {
      const reply = await turn(ctx)
      expect(round).toBe(2)
      expect(reply.results).toBeUndefined()
      expect(reply.sources).toEqual([{title:'Guide',url:'https://example.org/doc',quote:'Проверьте маркировку.'}])
      expect(reply.text).toContain('Не удалось подтвердить совет')
      expect(JSON.stringify(ctx.session.history)).not.toContain('сто лет')
    } finally {
      globalThis.fetch = original
      if (key === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = key
    }
  })
  test('quota error reaches caller without conversion to empty results', async () => {
    const { ctx } = fixture()
    ctx.search = async () => { const error = new Error('quota'); error.name = 'QuotaError'; throw error }
    await expect(new Executor(ctx).run('search', { user_want: 'ноутбук', queries: ['ноутбук'], new_request: false })).rejects.toHaveProperty('name', 'QuotaError')
  })
})
