import { expect } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { Update } from 'grammy/types'
import { Commerce } from './commerce'
import { Dispatcher } from './dispatch'
import type { Match, Results, TurnContext } from './domain'
import { Monitor } from './monitor'
import { Store } from './store'
import { telegram } from './telegram'
import { Executor } from './agent/execute'

const spec = { userWant:'Велосипед', queries:['Велосипед'] }
function results(count=2):Results {
  const cards = Array.from({length:count},(_,i):Match => ({
    id:String(i+1), title:`Велосипед ${i+1}`, desc:'', price:1000+i, currency:'KGS',
    images:[], url:`https://lalafo.kg/item/${i+1}`, params:{ Цвет:i ? 'Красный' : 'Синий' },
    decision:{ fit:i===count-1 ? 'possible' : 'direct', condition:'used', evidence:'strong',
      risk:'none', rank:i, warnings:[] },
  }))
  return { cards, spec, candidates:cards, collection:{raw:count,failedQueries:0,truncated:false,fxUnavailableSkipped:0},
    selection:{inputCount:count,acceptedCount:Math.max(0,count-1),uncertainCount:Math.min(count,1),rejectedCount:0} }
}
interface Call {
  method:string; id:number; body:{ rich_message?:{html:string}; html?:string; text?:string; draft_id?:number;
    payload:string; currency:string; prices:{amount:number}[]; ok?:boolean; show_alert?:boolean;
    reply_markup?:{inline_keyboard:{text:string;callback_data?:string;url?:string;copy_text?:{text:string}}[][]};
    message_thread_id?:number; message_id?:number }
}
const cleanup:(() => void)[] = []
export { fixture, results, type Call }
export function closeFixtures() { for (const stop of cleanup.splice(0)) stop() }
function fixture(result=results(), before?:(ctx:TurnContext)=>Promise<void>) {
  const db = new Database(':memory:',{strict:true}), prices = new Database(':memory:',{strict:true})
  const store = new Store(db), commerce = new Commerce(db,59)
  const calls:Call[] = []
  let next = 10
  const behavior = { fail:'', status:502, unavailable:false, searches:0, texts:[] as string[] }
  const draft = Promise.withResolvers<number>()
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    const method = new URL(req.url).pathname.split('/').at(-1)!
    if (req.headers.get('authorization') !== 'Bearer private-test' || req.url.includes('private-test') ||
        !req.headers.get('content-type')?.includes('application/json')) return new Response(null,{status:403})
    const body = await req.json() as Call['body']
    const id = body.message_id ?? ++next
    calls.push({method,id,body})
    if (method === 'sendRichMessageDraft') draft.resolve(body.draft_id!)
    if (behavior.fail === method) {
      behavior.fail = ''
      return Response.json({ok:false,error_code:behavior.status,description:'failure'},{status:behavior.status})
    }
    return Response.json({ok:true,result:/^(send|edit)/.test(method) ? {message_id:id} : true})
  }})
  const api = telegram('private-test',`http://127.0.0.1:${server.port}/telegram`).api
  const search = async () => { behavior.searches++; return result }
  const monitor = new Monitor(prices,search,async () => 1,uid => commerce.account(uid).pro)
  const dispatch = new Dispatcher(api,{store,monitor,plans:{commerce,price:59,username:'fixture_bot'},engine:{
    search,async turn(ctx) {
      behavior.texts.push(ctx.text)
      await before?.(ctx)
      const executor = new Executor(ctx)
      await executor.run('search',{user_want:ctx.text,queries:spec.queries,new_request:true})
      return behavior.unavailable ? {unavailable:true} : {results:executor.results}
    },
  }})
  const send = async (update:Update) => { expect(await dispatch.accept(update)).toBe(true); await dispatch.drain() }
  const all = (method:string) => calls.filter(c => c.method===method)
  const last = (method='sendRichMessage') => all(method).at(-1)!
  cleanup.push(() => { void server.stop(true); db.close(); prices.close() })
  return { api,dispatch,send,last,all,store,monitor,commerce,behavior,draft,prices }
}
