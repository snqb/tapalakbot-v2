import { afterEach, expect, test } from 'bun:test'
import { closeFixtures, fixture, results, type Call } from './flow-fixture'
import { detail, shareListing } from './ui'

afterEach(closeFixtures)

const source = 'https://lalafo.kg/bishkek/ads/velo-id-41?view=one&x=2'
const buttons = (call:Call) => call.body.reply_markup!.inline_keyboard.flat()

function pair() {
  const sample = results()
  sample.cards[0].url = source
  sample.cards[0].desc = 'PRIVATE_SELLER_TEXT'
  const f = fixture(sample)
  let seq = 0
  function buyer(userId:number, group=false, thread=10) {
    const from = {id:userId,is_bot:false,first_name:'Client'}
    const chat = group ? {type:'supergroup' as const,id:-1001,title:'Group'}
      : {type:'private' as const,id:userId,first_name:'Client'}
    const message = {from,chat,date:1,message_thread_id:thread}
    return {
      text:(text:string) => f.send({update_id:++seq,message:{...message,text,message_id:seq}}),
      tap:async (call:Call,suffix:string) => {
        const data = buttons(call).find(b=>b.callback_data?.endsWith(suffix))?.callback_data
        if (!data) throw Error(`Missing ${suffix}`)
        const id = String(++seq)
        await f.send({update_id:seq,callback_query:{id,from,chat_instance:'local',data,
          message:{...message,message_id:call.id}}})
        return id
      },
    }
  }
  return {...f,buyer}
}

test('sender chooses the public URL or the referral; link opening is free and only confirmed delivery rewards both',async () => {
  const {buyer,last,all,behavior,store,commerce} = pair()
  const sender = buyer(71), friend = buyer(72)
  await sender.text('PRIVATE_REQUEST')
  await sender.text('1')
  await sender.tap(last(),':save')
  const saved = last('editMessageText')
  const id = await sender.tap(saved,':share')
  const chooser = last()
  expect(chooser.body).toMatchObject({message_thread_id:10,ephemeral_message_parameters:{callback_query_id:id}})
  expect(last('answerCallbackQuery').body).toMatchObject({callback_query_id:id})
  const [plain,withBot,copy] = buttons(chooser)
  const direct = new URL(plain.url!)
  expect(direct.origin + direct.pathname).toBe('https://t.me/share/url')
  expect([...direct.searchParams]).toEqual([['url',source]])
  expect(copy.copy_text?.text).toBe(source)
  const referral = new URL(withBot.url!)
  expect(referral.searchParams.get('url')).toBe(source)
  const link = new URL(referral.searchParams.get('text')!.split(' ').at(-1)!)
  const payload = link.searchParams.get('start')
  expect(link.pathname).toBe('/fixture_bot')
  expect(payload).toBe(`ref_${commerce.account(71).code}`)
  expect(decodeURIComponent(JSON.stringify(chooser.body))).not.toContain('PRIVATE_')
  expect(store.favorites('tg-71:71:10').map(c=>c.id)).toEqual(['1'])
  expect(behavior.searches).toBe(1)
  await friend.text(`/start ${payload}`)
  const welcome = last()
  expect(welcome.body.rich_message?.html).toContain('Вы по приглашению')
  expect(behavior.searches).toBe(1)
  expect(commerce.account(71).bonus).toBe(0)
  expect(commerce.account(72).bonus).toBe(0)
  await friend.tap(welcome,'nav:example')
  await friend.tap(welcome,'nav:example')
  expect(behavior.searches).toBe(2)
  expect(commerce.account(71)).toMatchObject({bonus:3,remaining:5,invites:1})
  expect(commerce.account(72)).toMatchObject({bonus:3,remaining:5,invites:0})
  await sender.text('/invite')
  expect(last().body.rich_message?.html).toContain('1 из 10')
  expect(last().body.rich_message?.html).toContain('осталось: <b>3</b>')
  expect(all('sendInvoice')).toHaveLength(0)
})

test('opening another invite keeps the confirmed catalog and original attribution, even before the first search',async () => {
  const {buyer,commerce,store,last,behavior} = pair()
  const recipient = buyer(76)
  const invite = (id:number) => `/start ref_${commerce.account(id).code}`
  await recipient.text(invite(77))
  await recipient.text(invite(78))
  await recipient.text('Велосипед')
  const original = store.load('tg-76:76:10')
  await recipient.text(invite(78))
  expect(store.load('tg-76:76:10')).toEqual(original)
  await recipient.text('2')
  expect(last().body.rich_message?.html).toContain('Велосипед 2')
  expect(behavior.searches).toBe(1)
  expect(commerce.account(77).invites).toBe(1)
  expect(commerce.account(78).invites).toBe(0)
})

test('only the owner and original detail can open a private share sheet; refusal has no public fallback',async () => {
  const {buyer,last,all,commerce,behavior} = pair()
  const sender = buyer(101,true)
  await sender.text('Велосипед')
  await sender.text('1')
  const card = last()
  expect(JSON.stringify(card.body)).not.toContain(commerce.account(101).code)
  const before = all('sendRichMessage').length
  await buyer(102,true).tap(card,':share')
  await buyer(101,true,11).tap(card,':share')
  await sender.tap({...card,id:card.id+1},':share')
  expect(all('sendRichMessage')).toHaveLength(before)
  behavior.fail = 'sendRichMessage'; behavior.status = 400
  const id = await sender.tap(card,':share')
  expect(last().body).toMatchObject({chat_id:-1001,ephemeral_message_parameters:{callback_query_id:id}})
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
  expect(all('sendRichMessage')).toHaveLength(before+1)
  expect(all('sendMessage').some(c=>JSON.stringify(c.body).includes('ref_'))).toBe(false)
  await sender.tap(card,':save')
  await sender.tap(card,':share')
  expect(last('answerCallbackQuery').body.show_alert).toBe(true)
})

test('at the cap no new bonus is advertised; untrusted or long URLs do not leak into copy controls',async () => {
  const {buyer,commerce,last} = pair()
  const code = commerce.account(91).code
  for (let i=1;i<=10;i++) {
    commerce.visit(i,`ref_${code}`)
    commerce.reserve(i)!.commit(true)
  }
  const sender = buyer(91)
  await sender.text('/invite')
  expect(last().body.rich_message?.html).toContain('новых бонусов')
  expect(JSON.stringify(last().body)).not.toContain('ref_')
  await buyer(92).text(`/start ref_${code}`)
  expect(last().body.rich_message?.html).not.toContain('Вы по приглашению')
  const menu = shareListing(source+'a'.repeat(256),1,'fixture_bot',commerce.account(91))
  expect(menu.keyboard.inline_keyboard.flat().map(b=>b.text)).toEqual(['Только объявление'])
  for (const url of ['https://lalafo.kg.other.test/1','https://lalafo.kg@other.test/1','javascript:alert(1)','']) {
    expect(JSON.stringify(detail({...results().cards[0],url},1,'test').keyboard)).not.toContain(':share')
  }
})
