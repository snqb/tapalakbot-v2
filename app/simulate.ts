import { turn } from './agent'
import { interactiveSearch, search } from './search'
import { owner, type Results, type Session, type Visible } from './domain'
import { Monitor } from './monitor'
import { Database } from 'bun:sqlite'
import { page } from './ui/catalog'
import { kgs } from './domain'

const messages = process.argv.slice(2)
if (!messages.length) throw new Error('Pass one or more quoted messages for a single conversation')
const session:Session = { history:[] }
const db = new Database(':memory:',{strict:true})
const monitor = new Monitor(db,search,async () => { throw new Error('No notifications in simulation') },() => false)
const user = owner(1,1)
let cached:Results|undefined, visible:Visible[] = []
for (const [i,text] of messages.entries()) {
  const start = Date.now()
  const signal = AbortSignal.timeout(150_000), task = session.request?.taskId
  const reply = await turn({ session, text, cached, visible,
    progress:phase => console.info(JSON.stringify({phase})),
    signal, manage:cmd => monitor.manage(user,cmd),
    search:async (spec,progress) => {
      try { return await interactiveSearch(spec,progress,signal) }
      catch (error) {
        console.error(JSON.stringify({event:'search.failed',kind:(error as Error).name,
          status:(error as Error).message.match(/\((\d{3})\)/)?.[1]}))
        throw error
      }
    } })
  const results = reply.results
  if (results) {
    cached = results
    visible = []
    let offset = 0
    for (const fit of ['direct','possible']) {
      const cards = results.cards.filter(c => c.decision.fit === fit).sort((a,b) => (kgs(a) ?? Infinity) - (kgs(b) ?? Infinity))
      if (!cards.length) continue
      const {end} = page(cards,0,offset,'simulation',results,'asc',false,false)
      cards.slice(0,end).forEach((c,j) => visible.push({...c,number:j+1+offset}))
      offset += cards.length
    }
    if (session.request) session.request.shown = visible.map(({id,number,title}) => ({id,number,title}))
  } else if (session.request?.taskId !== task) {
    cached = undefined
    visible = []
  }
  console.info(JSON.stringify({turn:i+1,latencyMs:Date.now()-start,
    outcome:reply.unavailable ? 'unavailable' : results ? 'catalog' : 'text',
    sources:reply.sources?.length,collection:results?.collection,selection:results?.selection,
    budgetMax:results?.spec.priceMax,budgetMin:results?.spec.priceMin,currency:results?.spec.budgetCurrency,
    visible:visible.length,inspected:results?.candidates.filter(c => c.visualEvidence).length,
    recommended:results?.cards.filter(c => c.recommendation?.grounded).length }))
  if (reply.unavailable) process.exitCode = 1
}
db.close()
