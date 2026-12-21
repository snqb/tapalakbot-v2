import { afterEach, expect, test } from 'bun:test'
import type { Update } from 'grammy/types'
import { owner } from './domain'
import { closeFixtures, fixture, results, type Call } from './flow-fixture'
import { Transport } from './transport'
import { configure } from './setup'

const user = { id:77,first_name:'A',is_bot:false }
const chat = { id:user.id,type:'private' as const,first_name:'A' }
const message = { chat, from:user, date:1, message_id:1 }
let seq = 0
const text = (text:string,thread?:number):Update => ({update_id:++seq,message:{...message,text,message_thread_id:thread}})
function click(call:Call,suffix:string,thread?:number) {
  const data = call.body.reply_markup?.inline_keyboard.flat().find(b => b.callback_data?.endsWith(suffix))?.callback_data
  if (!data) throw Error(`Action ${suffix} not offered`)
  return {update_id:++seq,callback_query:{id:String(seq),chat_instance:'instance',from:user,data,
    message:{...message,message_id:call.id,message_thread_id:thread}}} satisfies Update
}
afterEach(closeFixtures)

test('a detail sends only its own visible question as Telegram copy text, including after save', async () => {
  const result = results()
  const broken = result.cards[1]!
  broken.desc = 'Есть трещина на корпусе.'
  broken.decision.condition = 'damaged'
  const {send,last,behavior} = fixture(result)
  await send(text('Велосипед до 3500 для сестры', 43))
  await send(text('2', 43))
  const item = last()
  await send(click(item, ':save', 43))
  for (const {body} of [item, last('editMessageText')]) {
    const copy = body.reply_markup!.inline_keyboard.flat().find(b => b.copy_text)!
    expect(copy.text).toBe('Скопировать вопрос')
    expect(copy.callback_data).toBeUndefined()
    expect(copy.url).toBeUndefined()
    expect(copy.copy_text!.text).toBe('Здравствуйте! Можете прислать крупное фото трещины? Она влияет на работу?')
    expect(body.rich_message!.html).toContain(copy.copy_text!.text)
  }
  await send(text('1', 43))
  expect(last().body.reply_markup!.inline_keyboard.flat().some(b => b.copy_text)).toBe(false)
  expect(behavior.searches).toBe(1)
})

test('group sends, owned numbers, save, compare and refresh use confirmed Telegram IDs',async () => {
  const {send,last,all,store,commerce,behavior} = fixture()
  await send(text('/start'))
  await send(text('Велосипед'))
  const [,first,second] = all('sendRichMessage')
  expect(JSON.stringify(first.body)).toContain('Подходят под запрос')
  expect(JSON.stringify(second.body)).toContain('С оговорками')
  expect(commerce.account(user.id).remaining).toBe(2)
  await send(click(first,':n:1',100))
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  await send(click(first,':n:1'))
  const save = last()
  await send(click(save,':save'))
  await send(click(save,':save'))
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  await send(text('2'))
  await send(click(last(),':save'))
  expect(store.favorites('tg-77').map(c=>c.id)).toEqual(['2','1'])
  await send(text('/saved'))
  await send(click(last(),':compare'))
  expect(last('sendWidget').body.html).toContain('Велосипед')
  const list = last()
  behavior.fail = 'sendWidget'; behavior.status = 400
  await send(click(list,':compare'))
  expect(JSON.stringify(last().body)).toContain('<table')
  await send(click(list,':n:2'))
  await send(click(last(),':remove'))
  expect(store.favorites('tg-77').map(c=>c.id)).toEqual(['2'])
  expect(JSON.stringify(all('editMessageText').at(-2)!.body)).not.toContain('Сохранено')
  expect(behavior.searches).toBe(1)
})

test('number pairs compare confirmed rows across groups without another turn or quota charge', async () => {
  const found = results(3)
  found.cards[2]!.desc = 'Комплектация: насос и замок'
  found.cards[1]!.desc = 'В комплекте насос'
  const {send,last,all,commerce,behavior} = fixture(found)
  await send(text('Велосипед', 7))
  const first = all('sendRichMessage')[0]!
  expect(first.body.rich_message!.html).toContain('«1 и 2»')
  await send(text('1 и 3', 7))
  expect(last().body.message_thread_id).toBe(7)
  expect(last().body.rich_message!.html).toContain('3. 1 002 сом</b> (+2)')
  expect(last().body.rich_message!.html).toContain('/item/1')
  expect(last().body.rich_message!.html).toContain('/item/3')
  expect(last().body.rich_message!.html).toContain('Комплект: насос и замок')
  expect(last().body.rich_message!.html).not.toMatch(/Уточнить|Здравствуйте/)
  expect(last().body.reply_markup?.inline_keyboard.flat() ?? []).toEqual([])
  await send(click(first, ':menu', 7))
  await send(click(last('editMessageReplyMarkup'), ':desc', 7))
  await send(text('№ 3 и № 1', 7))
  const sorted = last().body.rich_message!.html
  expect(sorted).toContain('3. 1 002 сом</b> (+1)')
  expect(sorted).toContain('/item/2')
  expect(sorted).not.toContain('/item/1')
  expect(sorted).toContain('Комплект: <b>насос и замок</b>')
  expect(sorted).toContain('Комплект: <b>насос</b>')
  await send(text('2 и 2', 7))
  expect(last().body.rich_message!.html).toContain('два разных номера')
  await send(text('1 и 3', 8))
  expect(last().body.rich_message!.html).toContain('из текущей выдачи')
  expect(last().body.rich_message!.html).not.toContain('/item/')
  expect(behavior.texts).toEqual(['Велосипед'])
  expect(commerce.account(77).remaining).toBe(2)
})

test('pagination, exact back and ambiguous sort with two independent groups',async () => {
  const {send,last,all,store,behavior} = fixture(results(180))
  await send(text('Велосипед'))
  const first = all('sendRichMessage')[0]
  const shown = () => store.load('tg-77').request!.shown.map(c => c.id)
  const original = shown()
  await send(click(first,':next'))
  expect(shown()).not.toContain('1')
  await send(text('1 и 180'))
  expect(last().body.rich_message!.html).toContain('из текущей выдачи')
  await send(click(last('editMessageText'),':back'))
  expect(shown()).toEqual(original)
  await send(click(last('editMessageText'),':menu'))
  expect(shown()).toEqual(original)
  const menu = last('editMessageReplyMarkup')
  behavior.fail = 'editMessageText'
  await send(click(menu,':desc'))
  expect(shown()).toEqual(['180'])
  const proposed = last('editMessageText')
  expect(proposed.id).toBe(first.id)
  await send(text('1 и 180'))
  expect(last().body.rich_message!.html).not.toContain('/item/')
  expect(last().body.rich_message!.html).toContain('из текущей выдачи')
  await send(click(proposed,':n:1'))
  expect(shown()[0]).toBe('179')
  expect(JSON.stringify(last().body)).toContain('/item/179')
  expect(behavior.searches).toBe(1)
})

test('bell draft, manual currency bounds, enable once, seed both groups, pause and delete',async () => {
  const {send,last,monitor,prices} = fixture()
  const tracks = () => monitor.manage(owner(77,77),{action:'list'}).tracks
  await send(text('Велосипед'))
  await send(click(last(),':bell'))
  await send(click(last(),':budget'))
  await send(text('от 200 до 100 $'))
  expect(tracks()).toEqual([])
  await send(text('от 100 до 200 $'))
  const enable = last('editMessageText')
  await send(click(enable,':enable'))
  await send(click(enable,':enable'))
  expect(tracks()).toHaveLength(1)
  expect(tracks()[0]).toMatchObject({minutes:1440,budgetCurrency:'USD',priceMin:100,priceMax:200,directOnly:true})
  expect(prices.query('SELECT item_id FROM track_seen_items WHERE rejected=0').all()).toHaveLength(2)
  await send(text('/track'))
  await send(click(last(),':pause:1'))
  expect(tracks()[0].enabled).toBe(false)
  await send(click(last('editMessageText'),':resume:1'))
  expect(tracks()[0].enabled).toBe(true)
  await send(click(last('editMessageText'),':stop:1'))
  await send(click(last('editMessageText'),':confirm:1'))
  expect(tracks()).toEqual([])
})

test('a welcome example searches exactly the visible request once, only in its own topic',async () => {
  const {send,last,commerce,behavior} = fixture()
  await send(text('/start',12))
  const welcome = last()
  const visible = welcome.body.rich_message!.html.split('<blockquote>')[1].split('</blockquote>')[0]
  await send(click(welcome,'nav:example',13))
  expect(behavior.texts).toEqual([])
  await send(click(welcome,'nav:example',12))
  await send(click(welcome,'nav:example',12))
  expect(behavior.texts).toEqual([visible])
  expect(commerce.account(77).remaining).toBe(2)
  await send(text('/start',12))
  const previous = last()
  await send(text('Мой товар',12))
  await send(click(previous,'nav:example',12))
  expect(behavior.texts).toEqual([visible,'Мой товар'])
  await send(text('Ещё запрос',12))
  await send(text('/start',12))
  expect(JSON.stringify(last().body.reply_markup)).not.toContain('nav:example')
})

test('watch upgrade restores the reviewed budget and seed IDs only after an owned receipt and explicit enable',async () => {
  const {send,last,all,commerce,monitor,prices,behavior} = fixture()
  const tracks = () => monitor.manage(owner(77,77,12),{action:'list'}).tracks
  await send(text('Велосипед',12))
  await send(click(last(),':bell',12))
  await send(click(last(),':fit',12))
  await send(click(last('editMessageText'),':budget',12))
  await send(text('до 250 $',12))
  await send(click(last('editMessageText'),':interval',12))
  await send(click(last('editMessageText'),':fast',12))
  expect(all('sendInvoice')).toHaveLength(0)
  expect(last().body.rich_message?.html).toContain('из квитанции')
  await send(click(last(),'pay:accept',12))
  const invoice = last('sendInvoice').body
  expect(JSON.stringify(invoice)).not.toContain('Велосипед')
  const fields = {invoice_payload:invoice.payload,currency:'XTR' as const,total_amount:59}
  await send({update_id:++seq,pre_checkout_query:{...fields,id:'watch',from:user}})
  const receipt = {...fields,telegram_payment_charge_id:'watch',provider_payment_charge_id:''}
  await send({update_id:++seq,message:{...message,message_thread_id:12,successful_payment:receipt}})
  expect(commerce.account(77).pro).toBe(true)
  const paid = last('sendMessage')
  const action = paid.body.reply_markup!.inline_keyboard[0][0].callback_data!
  expect(action).toStartWith('watch:')
  await send(click(paid,action,13))
  await send(click({...paid,id:paid.id+1},action,12))
  expect(last().body.rich_message?.html).toContain('Условия Pro')
  await send(click(paid,action,12))
  const review = last()
  expect(review.body.rich_message?.html).toContain('каждые 15 минут')
  expect(review.body.rich_message?.html).toContain('250 USD')
  expect(review.body.rich_message?.html).toContain('в том числе с оговорками')
  await send(click(paid,action,12))
  expect(last().id).toBe(review.id)
  expect(tracks()).toEqual([])
  await send(click(review,':enable',12))
  await send(click(review,':enable',12))
  expect(tracks()).toHaveLength(1)
  expect(tracks()[0]).toMatchObject({minutes:15,priceMax:250,budgetCurrency:'USD',directOnly:false})
  expect(prices.query('SELECT item_id FROM track_seen_items WHERE rejected=0').all()).toHaveLength(2)
  expect(behavior.searches).toBe(1)
})

test('a superseded watch cannot sell a pass from stale terms',async () => {
  const {send,last,all} = fixture()
  await send(text('Велосипед'))
  await send(click(last(),':bell'))
  await send(click(last(),':fast'))
  const terms = last()
  await send(click(last('editMessageText'),':cancel'))
  await send(click(terms,'pay:accept'))
  expect(all('sendInvoice')).toHaveLength(0)
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
})

test('Pro deep link preserves the numbered view; a normal reset still clears it',async () => {
  const {send,last,store,behavior,all} = fixture()
  await send(text('/start'))
  await send(click(last(),'nav:pro'))
  await send(click(last(),'nav:terms'))
  expect(all('sendInvoice')).toHaveLength(0)
  await send(text('Велосипед'))
  const current = store.load('tg-77').request
  await send(text('/start pro'))
  expect(last().body.rich_message?.html).toContain('59 Stars')
  expect(store.load('tg-77').request).toEqual(current)
  await send(text('2'))
  expect(last().body.rich_message?.html).toContain('Велосипед 2')
  expect(behavior.searches).toBe(1)
  await send(text('/reset'))
  expect(store.load('tg-77').request).toBeUndefined()
})

test('quota checkout offers a manual retry in the original private topic, without replay',async () => {
  const {send,last,all,commerce,behavior} = fixture()
  for (let i=0;i<3;i++) await send(text('Велосипед',12))
  const blocked = 'Теперь до 20 000 сом'
  await send(text(blocked,12))
  expect(last().body.rich_message?.html).toContain('Лимит исчерпан')
  await send(click(last(),'nav:terms',12))
  await send(click(last(),'pay:accept',12))
  const invoice = last('sendInvoice').body
  expect(invoice.message_thread_id).toBe(12)
  expect(JSON.stringify(invoice)).not.toContain(blocked)
  const fields = {currency:'XTR' as const,total_amount:59,invoice_payload:invoice.payload}
  await send({update_id:++seq,pre_checkout_query:{...fields,from:user,id:'limited'}})
  const receipt = {...fields,telegram_payment_charge_id:'limited',provider_payment_charge_id:''}
  for (let i=0;i<2;i++) await send({update_id:++seq,message:{...message,message_thread_id:12,successful_payment:receipt}})
  expect(last('sendMessage').body).toMatchObject({message_thread_id:12,protect_content:true,
    reply_markup:{inline_keyboard:[[{copy_text:{text:blocked}}]]}})
  expect(all('sendMessage').filter(c=>c.body.text?.includes('Оплата получена'))).toHaveLength(1)
  expect(behavior.searches).toBe(3)
  expect(commerce.account(77).remaining).toBe(27)
  await send(text(blocked,12))
  expect(behavior.searches).toBe(4)
  expect(commerce.account(77).remaining).toBe(26)
})

test('only accepted terms issue an invoice; settlement and refund each apply once',async () => {
  const {send,last,all,commerce} = fixture()
  await send(text('/pro'))
  await send(click(last(),'nav:terms'))
  const terms = last()
  await send(click(terms,'pay:accept',200))
  expect(all('sendInvoice')).toHaveLength(0)
  await send(click(terms,'pay:accept'))
  await send(click(terms,'pay:accept'))
  expect(all('sendInvoice')).toHaveLength(1)
  const invoice = last('sendInvoice').body
  expect(invoice.currency).toBe('XTR')
  const fields = {invoice_payload:invoice.payload,currency:'XTR' as const,total_amount:invoice.prices[0].amount}
  await send({update_id:++seq,pre_checkout_query:{...fields,total_amount:1,id:'wrong',from:user}})
  expect(last('answerPreCheckoutQuery').body.ok).toBe(false)
  await send({update_id:++seq,pre_checkout_query:{...fields,id:'checkout',from:user}})
  expect(last('answerPreCheckoutQuery').body.ok).toBe(true)
  expect(commerce.account(77).pro).toBe(false)
  const receipt = {...fields,telegram_payment_charge_id:'test-charge',provider_payment_charge_id:''}
  for (let i=0;i<2;i++) await send({update_id:++seq,message:{...message,successful_payment:receipt}})
  expect(commerce.account(77).remaining).toBe(30)
  expect(commerce.stats().paid).toBe(1)
  await send(text('Велосипед'))
  await send(click(last(),':bell'))
  await send(click(last(),':interval'))
  await send(click(last('editMessageText'),':m15'))
  await send(click(last('editMessageText'),':enable'))
  await send(text('/track'))
  expect(JSON.stringify(last().body)).toContain('15 мин')
  for (let i=0;i<2;i++) await send({update_id:++seq,message:{...message,refunded_payment:receipt}})
  expect(commerce.stats().refunded).toBe(1)
  expect(commerce.account(77).pro).toBe(false)
  await send(text('/track'))
  expect(JSON.stringify(last().body)).toContain('раз в день')
})

test('invitation qualifies only after confirmed nonempty delivery; duplicates do not spend',async () => {
  const {send,commerce,behavior,all} = fixture()
  await send(text(`/start ref_${commerce.account(3).code}`))
  behavior.unavailable = true
  await send(text('проверить'))
  behavior.unavailable = false
  behavior.fail = 'sendRichMessage'
  await send(text('искать'))
  expect(all('sendRichMessage')).toHaveLength(3)
  expect(commerce.account(77).remaining).toBe(3)
  expect(commerce.account(3).invites).toBe(0)
  const request = text('искать ещё')
  await send(request); await send(request)
  expect(commerce.account(3).remaining).toBe(6)
  expect(commerce.account(77).remaining).toBe(5)
})

test('an unavailable or unconfirmed replacement keeps the last delivered numbers',async () => {
  const {send,store,behavior,last} = fixture()
  await send(text('Первый поиск'))
  const previous = store.load('tg-77').request!
  expect(previous.shown.map(c=>c.number)).toEqual([1,2])
  behavior.unavailable = true
  await send(text('Второй поиск'))
  expect(store.load('tg-77').request).toEqual(previous)
  behavior.unavailable = false
  behavior.fail = 'sendRichMessage'
  await send(text('Третий поиск'))
  expect(store.load('tg-77').request).toEqual(previous)
  await send(text('2'))
  expect(JSON.stringify(last().body)).toContain('Велосипед 2')
})

test('stop draft cancels its own topic and busy dialog keeps only the latest text',async () => {
  const gate = Promise.withResolvers<void>()
  const {dispatch,draft,behavior,commerce} = fixture(results(),async ctx => {
    if (ctx.text==='first') await gate.promise
  })
  await dispatch.accept(text('first',4))
  const draft_id = await draft.promise
  await dispatch.accept({update_id:++seq,stopped_message_generation:{chat,message_thread_id:5,draft_id}})
  const order = commerce.invoice(77,true)
  await dispatch.accept({update_id:++seq,pre_checkout_query:{id:'fast',from:user,currency:'XTR',invoice_payload:order.payload,total_amount:59}})
  await dispatch.accept({update_id:++seq,message:{...message,successful_payment:{
    currency:'XTR',invoice_payload:order.payload,total_amount:59,telegram_payment_charge_id:'fast',provider_payment_charge_id:'',
  }}})
  expect(commerce.account(77).pro).toBe(true)
  await dispatch.accept(text('second',4)); await dispatch.accept(text('third',4))
  await dispatch.accept({update_id:++seq,stopped_message_generation:{chat,message_thread_id:4,draft_id}})
  gate.resolve(); await dispatch.drain()
  expect(behavior.texts).toEqual(['first','third'])
  expect(commerce.account(77).remaining).toBe(29)
})

test('webhook verifies its secret, readiness gates and setup uses explicit Bot API routes',async () => {
  const {api,dispatch,last,all} = fixture()
  const transport = new Transport(dispatch,'unit')
  const ready = () => transport.handle(new Request('http://localhost/ready'))
  const post = (secret:string) => transport.handle(new Request('http://localhost/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(text('/help'))}))
  expect((await ready()).status).toBe(503)
  await transport.start(api,'https://example.org/webhook')
  transport.marketplace = true
  expect((await ready()).status).toBe(200)
  expect((await post('fake')).status).toBe(403)
  expect((await post('unit')).status).toBe(200)
  await dispatch.drain()
  expect(all('sendRichMessage')).toHaveLength(1)
  transport.stop()
})

test('owner invitation welcomes only a new private recipient, without a search, reset or referral',async () => {
  const {send,last,all,commerce,store,behavior} = fixture()
  const guest = {...chat,id:91}
  const base = {date:1,message_id:22,from:user,chat:guest,message_thread_id:18}
  const grant = {...base,write_access_allowed:{inviter:user}}
  for (const permission of [{from_request:true},{web_app_name:'app'},{from_attachment_menu:true}] as const) {
    await send({update_id:++seq,message:{...base,write_access_allowed:permission}})
  }
  await send({update_id:++seq,message:{...grant,chat:{type:'group',id:-42,title:'Test'}}})
  expect(all('sendRichMessage')).toHaveLength(0)
  const update = {update_id:++seq,message:grant}
  await send(update)
  await send(update)
  expect(last().body.rich_message?.html).toContain('Что ищем')
  expect(last().body).toMatchObject({chat_id:91,message_thread_id:18})
  expect(commerce.stats()).toMatchObject({users:1,searches:0,referrals:0})
  expect(commerce.account(91)).toMatchObject({remaining:3,pro:false})
  store.save('tg-91:91:18',{history:[],cityId:103185})
  await send({update_id:++seq,message:grant})
  expect(store.load('tg-91:91:18').cityId).toBe(103185)
  expect(all('sendRichMessage')).toHaveLength(1)
  expect(behavior.texts).toEqual([])
})

test('profile updates preserve private topic settings unless the fee is explicitly accepted',async () => {
  const {api,last} = fixture()
  await configure(api)
  expect<object>(last('setMySettings').body).toEqual({callback_query_mode:'default'})
  expect(JSON.stringify(last('setMyDescription').body)).not.toContain('отдельную тему')
  await configure(api,true)
  expect(last('setMySettings').body).toMatchObject({has_topic_sidebar:true,callback_query_mode:'default'})
})

test('group buttons hand off privately without disclosing the account, callback still acknowledged',async () => {
  const {send,last,all,commerce} = fixture()
  const group = {id:-401,title:'Local group',type:'supergroup' as const}
  await send({update_id:++seq,message:{...message,chat:group,text:'/start',message_thread_id:8}})
  const welcome = last()
  for (const page of ['pro','invite']) {
    const update = click(welcome,`nav:${page}`,8)
    const cb = update.callback_query
    await send({update_id:update.update_id,callback_query:{...cb,message:{...cb.message,chat:group}}})
    expect(last().body).toMatchObject({message_thread_id:8,ephemeral_message_parameters:{callback_query_id:cb.id}})
    expect(last().body.rich_message?.html).toContain(`https://t.me/fixture_bot?start=${page}`)
    expect(JSON.stringify(last().body)).not.toContain(commerce.account(user.id).code)
    expect(last('answerCallbackQuery').body).toMatchObject({callback_query_id:cb.id})
  }
  expect(all('sendInvoice')).toHaveLength(0)
  await send(text('/start invite'))
  expect(last().body.rich_message?.html).toContain(`ref_${commerce.account(user.id).code}`)
})

test('empty searches use one free slot each, old users cannot join again via invitation',async () => {
  const {send,last,store,commerce,behavior} = fixture(results(0))
  store.save('tg-77:77:12',{history:[]})
  await send(text(`/start ref_${commerce.account(20).code}`))
  await send(text('/city'))
  const menu = last()
  await send(click(menu,'city:103185'))
  expect(store.load('tg-77').cityId).toBe(103185)
  await send(click(menu,'city:all'))
  expect(store.load('tg-77').cityId).toBe(103185)
  for (let i=0;i<4;i++) await send(text('Велосипед'))
  expect(behavior.searches).toBe(3)
  expect(JSON.stringify(last().body)).toContain('Лимит исчерпан')
  expect(commerce.account(20).invites).toBe(0)
  expect(commerce.account(77).remaining).toBe(0)
  expect(store.db.query('SELECT inviter FROM commerce_users WHERE user_id=77').get()).toEqual({inviter:null})
})

test('approved notes arrive with their own price-order numbers and independent save controls',async () => {
  const r = results()
  for (const c of r.cards) c.recommendation = {grounded:true,why:`Обоснование ${c.id}`,check:'Уточнить размер рамы.'}
  const {send,all,store} = fixture(r)
  await send(text('Сравни'))
  const details = all('sendRichMessage').slice(2)
  expect(details).toHaveLength(2)
  for (const [index,item] of details.entries()) {
    expect(JSON.stringify(item.body)).toContain(`Обоснование ${index+1}`)
    expect(JSON.stringify(item.body)).toContain('Уточнить размер рамы.')
    expect(JSON.stringify(item.body)).toContain(`№ ${index+1}`)
    await send(click(item,':save'))
  }
  expect(store.favorites('tg-77').map(c=>c.id)).toEqual(['2','1'])
})
