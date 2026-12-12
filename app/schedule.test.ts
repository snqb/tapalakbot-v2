import { afterEach, expect, test } from 'bun:test'
import { owner, type TrackCommand } from './domain'
import { closeFixtures, fixture, type Call } from './flow-fixture'
import { trackingList, trackingFrequency } from './ui'

afterEach(closeFixtures)

function daily() {
  const f = fixture()
  const from = {id:77, first_name:'A', is_bot:false}
  const message = {chat:{...from, type:'private' as const}, from, message_id:1, date:1, message_thread_id:12}
  const manage = (command:TrackCommand) => f.monitor.manage(owner(77,77,12),command)
  const track = manage({action:'create', userWant:'Стол', queries:['стол'], cityId:103185,
    budgetCurrency:'USD', priceMax:250, seedIds:['11','12'], minutes:1440}).track!
  let seq = 0
  const say = (text:string) => f.send({update_id:++seq,message:{...message,text}})
  const open = async () => {
    await say('/track')
    return f.last()
  }
  const tap = async (call:Call, suffix:string, thread=12) => {
    const data = call.body.reply_markup?.inline_keyboard.flat().find(b => b.callback_data?.endsWith(suffix))?.callback_data
    if (!data) throw Error(`Button not offered: ${suffix}`)
    await f.send({update_id:++seq,callback_query:{id:String(seq), from, chat_instance:'chat', data,
      message:{...message,message_id:call.id,message_thread_id:thread}}})
  }
  const purchase = async () => {
    await tap(await open(),`:fast:${track.id}`)
    expect(f.last().body.rich_message?.html).toContain('Частота останется прежней')
    await tap(f.last(),'pay:accept')
    const invoice = f.last('sendInvoice').body
    expect(JSON.stringify(invoice)).not.toContain('Стол')
    const fields = {invoice_payload:invoice.payload, currency:'XTR' as const, total_amount:invoice.prices[0].amount}
    await f.send({update_id:++seq,pre_checkout_query:{...fields,id:'schedule',from}})
    const payment = {...fields,telegram_payment_charge_id:'upgrade',provider_payment_charge_id:''}
    await f.send({update_id:++seq,message:{...message,successful_payment:payment}})
    const receipt = f.last('sendMessage')
    const action = receipt.body.reply_markup!.inline_keyboard[0][0].callback_data!
    const refund = () => f.send({update_id:++seq,message:{...message,refunded_payment:payment}})
    return { receipt, action, refund }
  }
  return {...f, manage, open, tap, say, purchase, track, tracks:() => manage({action:'list'}).tracks}
}

test('upgrade a daily watch without a current search, duplicate, reset of seen items or automatic schedule change', async () => {
  const {tracks,prices,purchase,tap,track,last,behavior,commerce,all} = daily()
  prices.run('INSERT INTO track_seen_items (track_id,item_id,rejected) VALUES (?,?,1)',[track.id,'13'])
  prices.run("UPDATE user_tracks SET last_checked_at=datetime('now','-20 minutes')")
  const before = prices.query('SELECT item_id,rejected FROM track_seen_items ORDER BY item_id').all()
  const checked = prices.query('SELECT last_checked_at FROM user_tracks').get()
  const saved = tracks()
  const {receipt,action} = await purchase()
  expect(receipt.body.text).toContain('Частота пока не изменилась')
  expect(commerce.account(77).pro).toBe(true)
  expect(tracks()).toEqual(saved)
  await tap(receipt,action,13)
  await tap({...receipt,id:receipt.id+1},action)
  expect(last().body.rich_message?.html).toContain('Условия Pro')
  await tap(receipt,action)
  const review = last()
  expect(review.body.rich_message?.html).toContain('Ош · до 250 USD')
  expect(tracks()).toEqual(saved)
  await tap(review,':m15:1')
  expect(tracks()).toHaveLength(1)
  expect(tracks()[0]).toMatchObject({id:track.id,minutes:15,effectiveMinutes:15,priceMax:250,budgetCurrency:'USD'})
  expect(prices.query('SELECT last_checked_at FROM user_tracks').get()).toEqual(checked)
  expect(prices.query('SELECT item_id,rejected FROM track_seen_items ORDER BY item_id').all()).toEqual(before)
  await tap(review,':m60:1')
  await tap(receipt,action)
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(tracks()[0].minutes).toBe(15)
  expect(all('sendInvoice')).toHaveLength(1)
  expect(behavior.searches).toBe(0)
  expect(commerce.account(77).remaining).toBe(30)
})

test('Pro can keep the original frequency or switch it in place; a refund invalidates old Pro controls',async () => {
  const {purchase,tap,last,open,tracks,all} = daily()
  const {receipt,action,refund} = await purchase()
  await tap(receipt,action)
  await tap(last(),':open:1')
  expect(tracks()[0].minutes).toBe(1440)
  await tap(await open(),':frequency:1')
  await tap(last('editMessageText'),':m60:1')
  expect(tracks()[0].minutes).toBe(60)
  await tap(last('editMessageText'),':frequency:1')
  const review = last('editMessageText')
  await refund()
  await tap(review,':m15:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(tracks()[0]).toMatchObject({minutes:60,effectiveMinutes:1440})
  expect(all('sendInvoice')).toHaveLength(1)
})

test('revised, paused and removed subscriptions cannot create an invoice from old terms',async () => {
  for (const command of [{action:'update',priceMax:125},{action:'pause'},{action:'stop'}] as const) {
    const {open,tap,last,manage,all} = daily()
    await tap(await open(),':fast:1')
    const terms = last()
    expect(manage({...command,id:1}).error).toBeUndefined()
    await tap(terms,'pay:accept')
    expect(all('sendInvoice')).toHaveLength(0)
    expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  }
})

test('a filter edit after settlement blocks an outdated frequency selection but keeps paid access',async () => {
  const {purchase,manage,tracks,tap,last,commerce} = daily()
  const {receipt,action} = await purchase()
  await tap(receipt,action)
  manage({action:'update',id:1,priceMax:140})
  await tap(last(),':m15:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(tracks()[0]).toMatchObject({priceMax:140,minutes:1440})
  expect(commerce.account(77).pro).toBe(true)
})

test('only eligible schedules show the sale; long requests keep their full escaped text outside the list',() => {
  const {track} = daily()
  const controls = (t:typeof track) => JSON.stringify(trackingList([t],'view',0,'offer').keyboard)
  expect(controls(track)).toContain(':fast:1')
  expect(controls({...track,effectiveEnabled:false})).not.toContain(':fast:')
  expect(controls({...track,scheduleRevision:undefined})).not.toContain(':fast:')
  expect(controls({...track,minutes:15})).not.toContain(':fast:')
  expect(JSON.stringify(trackingList([track],'view').keyboard)).not.toContain(':fast:')
  const long = trackingFrequency({...track,userWant:'стол '.repeat(50)+'<дуб>'},'view')
  expect(long.html).toContain('<blockquote expandable><p>')
  expect(long.html).toContain('&lt;дуб&gt;</p></blockquote>')
  expect(long.html).toContain('250 USD')
})

test('saved watches identify the item without advertising an obsolete budget', () => {
  const { track } = daily()
  const updated = { ...track, budgetOverride:true, userWant:'Стол до 350 долларов' }
  const original = trackingList([{ ...track, userWant:'Стол до 250 долларов' }],'first')
  expect(original.html).toContain('<blockquote>Стол</blockquote>')
  expect(original.html).toContain('до 250 USD')
  const other = { ...track, id:2, userWant:'Кресло' }
  for (const result of [trackingList([updated,other],'list'), trackingList([updated],'detail')]) {
    expect(result.html).toContain('Стол')
    expect(result.html).toContain('до 250 USD')
    expect(result.html).not.toContain('350')
  }
})

test('paused legacy watch keeps its interval, seed, ownership and check time through fit and linked budget edits',async () => {
  const {track,manage,prices,open,tap,say,store,last,tracks,all,behavior}=daily()
  prices.run("UPDATE user_tracks SET monitor_legacy=1,monitor_minutes=NULL,notify_interval=6,last_checked_at='2026-12-11 23:15:00' WHERE id=?",[track.id])
  manage({action:'pause',id:track.id})
  const key=owner(77,77,12).id
  store.save(key,{history:[],request:{userWant:'Стол',queries:['стол'],taskId:'desk',trackingId:track.id,trackingEnabled:false,priceMax:250,budgetCurrency:'USD',shown:[],knownIds:[],poolIds:[]}})
  const card=await open()
  expect(card.body.rich_message?.html).toContain('05:15 (Бишкек)')
  expect(card.body.rich_message?.html).toContain('в том числе с оговорками')
  expect(JSON.stringify(card.body.reply_markup)).not.toContain(':fast:')
  await tap(card,':fit:1',13)
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  await tap(card,':fit:1')
  const strict=last('editMessageText')
  expect(strict.body.rich_message?.html).toContain('только без оговорок')
  await tap(card,':fit:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  await tap(strict,':budget:1')
  await say('400–100')
  expect(last('editMessageText').body.rich_message?.html).toContain('Не удалось прочитать бюджет')
  await say('100–200')
  expect(tracks()).toHaveLength(1)
  expect(tracks()[0]).toMatchObject({id:track.id,enabled:false,minutes:360,scheduleRevision:undefined,directOnly:true,priceMin:100,priceMax:200,budgetCurrency:'USD',lastCheckedAt:Date.UTC(2026,11,11,23,15)})
  expect(store.load(key).request).toMatchObject({taskId:'desk',trackingId:track.id,trackingEnabled:false,priceMin:100,priceMax:200,budgetOverride:true,budgetCurrency:'USD'})
  expect(store.load(key).request).not.toHaveProperty('directOnly')
  expect(prices.query('SELECT item_id FROM track_seen_items WHERE track_id=? AND rejected=0 ORDER BY item_id').all(track.id)).toEqual([{item_id:'11'},{item_id:'12'}])
  expect(all('sendInvoice')).toHaveLength(0)
  expect(behavior.texts).toEqual([])
})

test('stale text, old deletion confirmation and another watch cannot overwrite the current task',async () => {
  const {track,manage,open,tap,say,last,tracks,store,behavior}=daily()
  manage({action:'pause',id:track.id})
  const other=manage({action:'create',userWant:'Кресло',queries:['кресло'],minutes:1440,priceMax:2000,budgetCurrency:'KGS'}).track!
  const key=owner(77,77,12).id
  const request={userWant:'Кресло',queries:['кресло'],taskId:'chair',trackingId:other.id,trackingEnabled:true,priceMax:2000,budgetCurrency:'KGS',knownIds:[],poolIds:[],shown:[]}
  store.save(key,{history:[],request})
  const focus=async () => {
    const list=await open()
    expect(JSON.stringify(list.body.reply_markup)).not.toContain(':stop:')
    await tap(list,':open:1')
    return last('editMessageText')
  }
  await tap(await focus(),':budget:1')
  const oldPrompt=last('editMessageText')
  manage({action:'update',id:track.id,priceMax:50})
  manage({action:'update',id:track.id,priceMax:250})
  await say('до 90 $')
  expect(last().body.rich_message?.html).toContain('Бюджет не изменён')
  await tap(oldPrompt,':any:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(tracks().find(t=>t.id===track.id)?.priceMax).toBe(250)
  await tap(await focus(),':budget:1')
  await tap(last('editMessageText'),':any:1')
  await tap(last('editMessageText'),':fit:1')
  expect(tracks().find(t=>t.id===track.id)).toMatchObject({directOnly:true,priceMax:null,priceMin:null,enabled:false})
  expect(store.load(key).request).toEqual(request)
  await tap(last('editMessageText'),':stop:1')
  const confirm=last('editMessageText')
  manage({action:'update',id:track.id,directOnly:false})
  await tap(confirm,':confirm:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(tracks()).toHaveLength(2)
  expect(behavior.searches).toBe(0)
})

test('leaving a saved budget prompt hands ordinary text back to the conversation',async () => {
  const {open,tap,last,say,tracks,behavior}=daily()
  await tap(await open(),':budget:1')
  const prompt=last('editMessageText')
  await tap(prompt,':open:1')
  await tap(prompt,':any:1')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  await say('Велосипед')
  await tap(await open(),':budget:1')
  await say('/help')
  await say('Кресло')
  expect(behavior.texts).toEqual(['Велосипед','Кресло'])
  expect(tracks()[0]).toMatchObject({priceMax:250,budgetCurrency:'USD'})
})
