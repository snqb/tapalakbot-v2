import { afterEach, expect, test } from 'bun:test'
import { Catalog } from '../catalog'
import { owner, type Session } from '../domain'
import { closeFixtures, fixture, results, type Call } from '../flow-fixture'
import { Chat } from '../telegram'
import { notification, page } from './catalog'

const picture = (id:string) => `https://img5.lalafo.com/i/${id}.jpeg`
function pool(size:number) {
  const found = results(size)
  for (const c of found.cards) c.images = [picture(c.id), picture(c.id + '-other')]
  return found
}
const action = (call:Call, ending:string) => {
  const data = call.body.reply_markup?.inline_keyboard.flat().find(b => b.callback_data?.endsWith(ending))?.callback_data
  if (!data) throw new Error(`Missing ${ending} action`)
  return data
}
const figures = (html:string) => [...html.matchAll(/<figure><img src="([^"]*)"\/><figcaption><a href="([^"]+)">Объявление № (\d+)<\/a><\/figcaption><\/figure>/g)].map(m => [m[1], m[2], Number(m[3])])
function delivery(size:number) {
  const found = pool(size), f = fixture(found)
  const session:Session = {history:[], request:{...found.spec,taskId:'t',poolIds:[],knownIds:[],shown:[]}}
  const catalog = new Catalog(found,'t'), chat = new Chat(f.api,owner(77,77,29))
  return {...f, found, session, catalog, deliver:() => catalog.deliver(chat,session), click:(c:Call,s:string) => catalog.click(chat,session,c.id,action(c,s))}
}
afterEach(closeFixtures)

test('only safe original first photos are shown; duplicates and gaps keep their listing numbers',() => {
  const found = pool(8), cards = found.cards
  const common = 'https://img5.lalafo.com/a.jpg?x=1&y=2'
  cards[0]!.images[0] = common
  cards[1]!.images[0] = 'https://img5.lalafo.com.example.org/x.jpg'
  cards[2]!.images = [common]
  cards[3]!.images = ['http://images.lalafo.kg/x.jpg']
  cards[4]!.images = ['https://user:pw@images.lalafo.kg/x.jpg']
  cards[5]!.images = ['https://img5.lalafo.com:8443/x.jpg']
  cards[6]!.images = ['https://img5.lalafo.com/\nignored.jpg']
  const v = page(cards,0,9,'one',found,'asc',false,false)
  const table = v.html.split('<details>')[0]!
  expect(table).not.toContain('<img'); expect(table).toContain('<b>1\u202f007</b>')
  expect(table).toContain('<th align="right">сом ↑</th>')
  expect(v.html).toContain('<details><summary>Фото объявлений · 3 из 8</summary>')
  expect(figures(v.html)).toEqual([[common.replace('&','&amp;'),cards[0]!.url,10],[picture('8'),cards[7]!.url,17]])
  expect(v.html).toContain(`<p><a href="${cards[2]!.url}">Объявление № 12</a> · то же фото, что у № 10.`)
  expect(v.html.match(/<img /g)).toHaveLength(2)
  expect(v.tableHtml).toContain(table); expect(v.tableHtml).not.toContain('<img')
  expect(page(cards,0,9,'one',found,'asc',false,false,true).html).not.toContain('Фото')
  expect(notification([cards[0]!],found.spec).html).not.toContain('<img')
})

test('all safe photos remain reachable across media, byte and tag boundaries; no skipped row',() => {
  for (const boundary of ['media','bytes','tags']) {
    const found = pool(81), cards = found.cards
    if (boundary === 'media') for (const c of cards) c.params = undefined
    if (boundary === 'tags') found.spec = {...found.spec, compareBy:['Цвет']}
    if (boundary === 'bytes') for (const c of cards) c.images[0] += '?' + 'x&'.repeat(320)
    for (let start = 0; start < cards.length;) {
      const v = page(cards,start,131,'page',found,'asc',false,start>0)
      const onPage = cards.slice(start,v.end)
      expect(onPage.length).toBeGreaterThan(0); expect(onPage.length).toBeLessThanOrEqual(50)
      if (!start) {
        if (boundary === 'media') expect(onPage.length).toBe(50)
        else expect(onPage.length).toBeLessThan(50)
      }
      expect(Buffer.byteLength(v.html)).toBeLessThanOrEqual(32767)
      expect((v.html.match(/<[a-z]/gi) ?? []).length).toBeLessThanOrEqual(499)
      expect(figures(v.html)).toEqual(onPage.map((c,i)=>[c.images[0]!.replaceAll('&','&amp;'),c.url,start+i+132]))
      expect(JSON.stringify(v.keyboard).includes(':next')).toBe(v.end<cards.length)
      start = v.end
    }
  }
  const found = pool(2)
  found.cards[0]!.images[0] = picture('x'.repeat(33000))
  const single = page(found.cards,0,0,'page',found,'asc',false,false)
  expect(single.end).toBe(1); expect(single.html).toContain('Фото не поместилось')
  expect(single.html).toContain(found.cards[0]!.url); expect(single.html).not.toContain('<img')
})

test('both tables and number bindings are usable while photos wait; a new page fences the old batch',async () => {
  const d = delivery(68)
  const blocked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let first = true
  d.api.config.use(async (prev,method,payload,signal) => {
    if (method === 'editMessageText' && first) {
      first = false
      blocked.resolve()
      await release.promise
    }
    return prev(method,payload,signal)
  })
  await d.deliver()
  await blocked.promise
  const [direct,possible] = d.all('sendRichMessage') as [Call,Call]
  for (const send of [direct,possible]) {
    expect(send.body.rich_message!.html).toMatch(/<b>1 0\d\d<\/b><\/td><td valign="top">\d+\. <a href=/)
    expect(send.body.rich_message!.html).not.toContain('<img')
    expect(send.body.message_thread_id).toBe(29)
  }
  expect(await d.click(direct,':n:1')).toMatchObject({number:1,id:'1'})
  expect(await d.click(possible,':n:68')).toMatchObject({number:68,id:'68'})
  const next = d.click(direct,':next')
  release.resolve()
  expect(await next).toBe(true)
  await d.catalog.drain()
  const edits = d.all('editMessageText').filter(c => c.id === direct.id)
  const [old,table] = edits as [Call,Call]
  expect(figures(old.body.rich_message!.html)).toHaveLength(8)
  expect(old.body.reply_markup).toEqual(direct.body.reply_markup)
  expect(table.body.rich_message!.html).not.toContain('<img')
  const last = edits.at(-1)!
  expect(last.body.reply_markup).toEqual(table.body.reply_markup)
  const shown = d.session.request!.shown
  expect(figures(last.body.rich_message!.html).map(([,url,n]) => [url,n])).toEqual(
    shown.slice(0,-1).map(r => [`https://lalafo.kg/item/${r.id}`,r.number]))
  expect(d.all('sendRichMessage')).toHaveLength(2)
  expect(await d.click(last,':back')).toBe(true)
  await d.catalog.drain()
  expect(d.session.request!.shown[0]!.id).toBe('1')
})

test('the next batch reuses only the confirmed Telegram files in order, including gaps and duplicates',async () => {
  const d = delivery(21)
  d.found.cards[1]!.images = []
  d.found.cards[2]!.images = d.found.cards[0]!.images
  const uploads: {html:string;media?:{id:string;media:{media:string}}[]}[] = []
  d.api.config.use(async (prev,method,payload,signal) => {
    const response = await prev(method,payload,signal)
    if (method === 'editMessageText' && 'rich_message' in payload && response.ok) {
      const html = payload.rich_message?.html
      if (!html?.includes('Подходят под запрос')) return response
      uploads.push({html,media:payload.rich_message?.media} as typeof uploads[number])
      const blocks = figures(html).map(([, , n]) => ({type:'photo',photo:[{file_id:`owned-${n}`}]}))
      Object.assign(response.result,{rich_message:{blocks:[{type:'details',blocks}]}})
    }
    return response
  })
  await d.deliver()
  await d.catalog.drain()
  expect(uploads.map(u => figures(u.html).length)).toEqual([7,15,18])
  expect(uploads[1]!.media?.map(m => m.media.media)).toEqual([1,4,5,6,7,8,9].map(n=>`owned-${n}`))
  expect(figures(uploads[1]!.html)[1]).toEqual(['tg://photo?id=p1',d.found.cards[3]!.url,4])
  expect(figures(uploads[1]!.html)[7]).toEqual([picture('10'),d.found.cards[9]!.url,10])
  expect(uploads[2]!.html).toContain('Фото объявлений · 19 из 20')
})

test('rejected and ambiguous media edits leave the confirmed table and controls intact without replay',async () => {
  for (const status of [400,502]) {
    const d = delivery(18)
    d.found.cards.at(-1)!.images = []
    d.behavior.fail = 'editMessageText'; d.behavior.status = status
    await d.deliver()
    await d.catalog.drain()
    const direct = d.all('sendRichMessage')[0]!
    expect(d.all('editMessageText')).toHaveLength(1)
    expect(d.last('editMessageText').id).toBe(direct.id)
    expect(d.all('sendRichMessage')).toHaveLength(2)
    expect(d.all('sendMessage')).toHaveLength(0)
    expect(await d.click(direct,':n:1')).toMatchObject({number:1,id:'1'})
    expect(await d.click(direct,':menu')).toBe(true)
    expect(await d.click(d.last('editMessageReplyMarkup'),':desc')).toBe(true)
    await d.catalog.drain()
    expect(figures(d.last('editMessageText').body.rich_message!.html)[0]).toEqual([picture('17'),d.found.cards[16]!.url,1])
    expect(d.session.request!.shown.at(-1)?.id).toBe('18')
  }
})

test('unconfirmed initial table never starts photos, binds numbers or starts another group',async () => {
  const d = delivery(3)
  d.behavior.fail = 'sendRichMessage'
  await expect(d.deliver()).rejects.toThrow()
  expect(d.all('sendRichMessage')).toHaveLength(1)
  expect(d.all('editMessageText')).toHaveLength(0)
  expect(d.all('sendMessage')).toHaveLength(0)
  expect(d.session.request!.shown).toEqual([])
})

test('an uncertain page change starts no photos until an owned callback proves the new cursor',async () => {
  const d = delivery(63)
  await d.deliver()
  await d.catalog.drain()
  const direct = d.all('sendRichMessage')[0]!
  const before = d.all('editMessageText').length
  d.behavior.fail = 'editMessageText'; d.behavior.status = 502
  expect(await d.click(direct,':next')).toBe(false)
  await d.catalog.drain()
  expect(d.all('editMessageText')).toHaveLength(before+1)
  expect(d.session.request!.shown.map(r=>r.id)).toEqual(['63'])
  const proposed = d.last('editMessageText')
  expect(proposed.id).toBe(direct.id)
  expect(proposed.body.rich_message!.html).not.toContain('<img')
  const number = Number(proposed.body.reply_markup!.inline_keyboard[0]![0]!.text.slice(2))
  const row = await d.click(proposed,`:n:${number}`)
  await d.catalog.drain()
  const figure = figures(d.last('editMessageText').body.rich_message!.html)[0]!
  expect(row).toMatchObject({number,url:figure[1]})
  expect(figure[2]).toBe(number)
})
