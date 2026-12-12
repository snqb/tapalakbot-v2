import { expect } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { Update } from 'grammy/types'
import { turn } from './agent'
import { Commerce } from './commerce'
import { Dispatcher } from './dispatch'
import type { Spec } from './domain'
import { results } from './flow-fixture'
import { Monitor } from './monitor'
import { Store } from './store'
import { telegram } from './telegram'
import { Transport } from './transport'

interface ModelRequest {
  messages:{role:string;content:string}[]
  tools:{function:{name:string;parameters:{properties:Record<string,unknown>}}}[]
}
type Body = {
  chat_id:number; message_thread_id?:number; name?:string; icon_custom_emoji_id?:string
  rich_message?:{html:string}; draft_id?:number
}

function completion(answer:string | undefined, topic:unknown) {
  const input = { user_want:'model expansion', queries:['Camry 70'], new_request:true, topic_name:topic,
    chat_id:999, message_thread_id:999, icon_custom_emoji_id:'untrusted' }
  const delta = answer === undefined ? {tool_calls:[{index:0, id:'first', type:'function',
    function:{name:'search',arguments:JSON.stringify(input)}}]} : {content:answer}
  const chunk = (delta:object,finish_reason:string|null) => 'data: ' + JSON.stringify({id:'local',
    object:'chat.completion.chunk',model:'local',created:1,choices:[{index:0,delta,finish_reason}]}) + '\n\n'
  return new Response(chunk(delta,null) + chunk({},answer === undefined ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}})
}

// Keep real webhook parsing, dispatch, AI SDK tool validation, SQLite, delivery and grammY HTTP.
// Only the external model, marketplace and Telegram endpoints are replaced.
export function topicFixture() {
  const db = new Database(':memory:',{strict:true}), prices = new Database(':memory:',{strict:true})
  const store = new Store(db), commerce = new Commerce(db,59)
  const behavior = { topic:'🚗 Toyota Camry 70' as unknown, answer:undefined as string | undefined, fail:'' }
  const models:ModelRequest[] = [], searches:Spec[] = []
  const calls:{method:string;body:Body}[] = []
  const gates = new Map<string, () => Promise<void>>()
  function hold(method:string) {
    const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    gates.set(method,() => {
      gates.delete(method)
      reached.resolve()
      return release.promise
    })
    return { reached:reached.promise, release:release.resolve }
  }
  let seq = 200, messageId = 1000
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/chat/completions') {
      models.push(await req.json() as ModelRequest)
      const reply = completion(behavior.answer,behavior.topic)
      await gates.get('model')?.()
      return reply
    }
    if (!path.startsWith('/telegram/') || req.headers.get('authorization') !== 'Bearer local-only') {
      return new Response(null,{status:403})
    }
    const method = path.slice('/telegram/'.length)
    const body = await req.json() as Body
    calls.push({method,body})
    await gates.get(method)?.()
    if (behavior.fail === method) return Response.json({ok:false,error_code:403,description:'denied'},{status:403})
    const result = method === 'getForumTopicIconStickers'
      ? [{type:'custom_emoji',emoji:'🚗',custom_emoji_id:'9876543210123456789'}, {type:'regular',emoji:'🏢'}]
      : method === 'sendRichMessage' ? {message_id:++messageId} : true
    return Response.json({ok:true,result})
  }})
  const origin = `http://127.0.0.1:${server.port}`
  const oldKey = process.env.OPENROUTER_API_KEY, oldUrl = process.env.OPENROUTER_BASE_URL
  process.env.OPENROUTER_API_KEY = 'local-model'
  process.env.OPENROUTER_BASE_URL = `${origin}/chat/completions`
  cleanup.push(() => {
    void server.stop(true)
    db.close(); prices.close()
    if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = oldKey
    if (oldUrl === undefined) delete process.env.OPENROUTER_BASE_URL
    else process.env.OPENROUTER_BASE_URL = oldUrl
  })
  const api = telegram('local-only',`${origin}/telegram`).api
  const search = async (spec:Spec) => {
    searches.push(spec)
    await gates.get('search')?.()
    return {...results(),spec}
  }
  const monitor = new Monitor(prices,search,async () => 1,uid => commerce.account(uid).pro)
  function start(workers=2) {
    const dispatch = new Dispatcher(api,{store:new Store(db),monitor,plans:{commerce,price:59,username:'local_bot'},
      engine:{turn,search}},workers)
    const transport = new Transport(dispatch,'local')
    async function post(message:NonNullable<Update['message']>) {
      const update:Update = {update_id:++seq,message}
      const response = await transport.handle(new Request(`${origin}/webhook`,{method:'POST',
        headers:{'X-Telegram-Bot-Api-Secret-Token':'local'},body:JSON.stringify(update)}))
      expect(response.status).toBe(200)
    }
    return {post,dispatch,async send(message:NonNullable<Update['message']>) {
      await post(message)
      await dispatch.drain()
    }}
  }
  return {start,store,behavior,models,searches,hold,all:(method:string) => calls.filter(c=>c.method===method).map(c=>c.body)}
}
const cleanup:(() => void)[] = []
export function closeTopicFixtures() { for (const stop of cleanup.splice(0)) stop() }
