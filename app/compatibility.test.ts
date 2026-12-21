import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { Store } from './store'
import { reconcile } from './search'
import { collect } from './market'
import { comparison } from './comparison'
import type { Match } from './domain'

function match(n:number):Match {
  return {id:String(n),price:n,currency:'KGS',title:'Ноутбук',desc:'',url:'https://lalafo.kg/item',images:[],
    decision:{fit:'direct',warnings:[],condition:'used',evidence:'strong',risk:'none'}}
}

test('placeholder price is dropped only with enough evidence; a large minority is kept',() => {
  const prices = (values:number[]) => reconcile(values.map(match),{inputCount:values.length,acceptedCount:values.length,uncertainCount:0,rejectedCount:0}).cards.map(c=>c.price)
  expect(prices([25,15000,16000,17000,18000])).toEqual([15000,16000,17000,18000])
  expect(prices([25,15000,16000,17000])).toContain(25)
  expect(prices([25,26,16000,17000,18000])).toContain(25)
  expect(prices([25,30,50,100,200])).toContain(25)
})

test('legacy history and buying state transfer once, never restoring obsolete numbers',() => {
  const db = new Database(':memory:',{strict:true})
  try {
    const old = JSON.stringify({messages:[{role:'user',content:'монитор'}],data:{'buying-request':{
      'task-id':'old','user-want':'монитор','price-max':8000,'tracking-id':5,'budget-currency':'KGS',
      'excluded-ids':[1,2],'shown-cards':[{id:3,number:1}],queries:['монитор'],
    }}})
    db.exec('CREATE TABLE sessions(bot_id TEXT,user_id TEXT,messages_json TEXT,updated_at INTEGER)')
    db.run('INSERT INTO sessions VALUES(?,?,?,1)',['tapalakbot','tg-3',old])
    db.run('INSERT INTO sessions VALUES(?,?,?,1)',['tapalakbot','tg-4','[{"role":"user","content":"город"}]'])
    const store = new Store(db)
    expect(store.load('tg-3').request).toMatchObject({taskId:'old',trackingId:5,priceMax:8000,excludedIds:['1','2'],shown:[]})
    expect(store.load('tg-4').history[0].content).toBe('город')
    store.save('tg-3',{history:[]})
    expect(new Store(db).load('tg-3').request).toBeUndefined()
    expect(db.query("SELECT messages_json FROM sessions WHERE user_id='tg-3'").get()).toEqual({messages_json:old})
  } finally { db.close() }
})

test('replace and clear textual budget; missing comparison values cannot replace source fields',async () => {
  const original = globalThis.fetch
  const source = match(14000)
  globalThis.fetch = Object.assign(async (url:RequestInfo|URL) => Response.json(String(url).includes('details/')
    ? {id:source.id,params:[{name:'ОЗУ',value:'16 ГБ'}],price:1} : {items:[source]}),{preconnect:original.preconnect})
  try {
    const request = {userWant:'ноутбук до 10 000 сом',queries:['ноутбук'],budgetOverride:true}
    for (const priceMax of [null,15000]) {
      const r = await collect({...request,priceMax})
      expect(r.spec.userWant).toBe('ноутбук')
      expect(r.candidates.map(c=>c.price)).toEqual([14000])
    }
    expect((await collect({...request,priceMax:5000})).candidates).toEqual([])
    await comparison(['ОЗУ'])!.finish([source])
    expect(source.comparisonParams).toEqual([{name:'ОЗУ',value:'16 ГБ'}])
    expect(source.price).toBe(14000)
    expect(source.params).toBeUndefined()
  } finally { globalThis.fetch = original }
})
