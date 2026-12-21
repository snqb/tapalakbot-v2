import { afterEach, expect, test } from 'bun:test'
import { closeTopicFixtures, topicFixture } from './topic-fixture'

afterEach(closeTopicFixtures)

function thread(id:number, userId=77) {
  const from = {id:userId,first_name:'Buyer',is_bot:false}
  const chat = {id:userId,first_name:'Buyer',type:'private' as const}
  const base = {chat,from,date:1,message_thread_id:id,is_topic_message:true as const}
  const implicit = {name:'New topic',icon_color:0x6fb9f0,is_name_implicit:true as const}
  let next = id
  return {
    created:{...base,message_id:id,forum_topic_created:implicit},
    edited:(edit:{name?:string;icon_custom_emoji_id?:string}) => ({...base,message_id:++next,forum_topic_edited:edit}),
    text:(text:string) => ({...base,message_id:++next,text}),
  }
}

test('first Gemini call titles the owned topic while search is pending; a pending edit cannot delay results',async () => {
  const f = topicFixture(), {post,dispatch} = f.start(), t = thread(17)
  const search = f.hold('search'), edit = f.hold('editForumTopic'), sent = f.hold('sendRichMessage')
  const query = 'Найди Toyota Camry 70'
  await post(t.created)
  await post(t.text(query))
  try {
    await Promise.all([search.reached,edit.reached])
    expect(f.all('editForumTopic')).toEqual([{chat_id:77,message_thread_id:17,name:'Toyota Camry 70',
      icon_custom_emoji_id:'9876543210123456789'}])
    expect(f.searches[0]).toMatchObject({userWant:query,queries:['Camry 70']})
    expect(f.searches[0]).not.toHaveProperty('topic_name')
    search.release()
    await sent.reached
    expect(f.all('sendRichMessage')[0]?.rich_message?.html).toContain('Подходят под запрос')
    expect(f.models).toHaveLength(1)
    expect(f.models[0]?.tools.find(t=>t.function.name==='search')?.function.parameters.properties).toHaveProperty('topic_name')
  } finally {
    search.release(); sent.release(); edit.release()
    await dispatch.drain()
  }
  expect(JSON.stringify(f.store.load('tg-77:77:17'))).not.toContain('🚗')
  const restarted = f.start()
  await restarted.post(t.created)
  f.behavior.topic = '🚲 Велосипед'
  await restarted.send(t.text('Только с автоматом'))
  expect(f.models).toHaveLength(2)
  expect(JSON.stringify(f.models[1]?.tools)).not.toContain('topic_name')
  expect(f.all('editForumTopic')).toHaveLength(1)
  expect(f.all('getForumTopicIconStickers')).toHaveLength(1)
},2500)

test('a budget copied by Gemini does not become a permanent topic name',async () => {
  const f = topicFixture(), {post,send} = f.start(), t = thread(55)
  f.behavior.topic = '🏃 Беговая дорожка до 15000 сом'
  await post(t.created)
  await send(t.text('Найди беговую дорожку до 15000 сом'))
  expect(f.all('editForumTopic')).toEqual([{chat_id:77,message_thread_id:55,name:'🏃 Беговая дорожка'}])
})

test('a pending private request survives restart; no match uses exactly one emoji, edits stay in their chat',async () => {
  const f = topicFixture(), paused = f.start(0), office = thread(32), car = thread(32,91)
  f.behavior.topic = '🏢 Офис в Бишкеке'
  await paused.post(office.created)
  await paused.post(office.text('Хочу арендовать офис в Бишкеке'))
  const live = f.start()
  await live.dispatch.drain()
  await live.post(car.created)
  f.behavior.topic = '🚗 Toyota Camry 70'
  await live.send(car.text('Camry 70'))
  expect(f.all('editForumTopic')).toEqual([
    {chat_id:77,message_thread_id:32,name:'🏢 Офис в Бишкеке'},
    {chat_id:91,message_thread_id:32,name:'Toyota Camry 70',icon_custom_emoji_id:'9876543210123456789'},
  ])
  expect(f.all('getForumTopicIconStickers')).toHaveLength(1)
})

test('explicit names and icons, icon removal and edits before a replayed creation survive restart',async () => {
  const f = topicFixture(), {post} = f.start()
  const named = thread(10), custom = thread(20), removed = thread(30)
  await post({...named.created,forum_topic_created:{name:'Мой список',icon_color:123}})
  await post({...custom.created,forum_topic_created:{...custom.created.forum_topic_created,icon_custom_emoji_id:'123'}})
  await post(removed.edited({icon_custom_emoji_id:''}))
  const restarted = f.start()
  for (const t of [named,custom,removed]) {
    await restarted.post(t.created)
    await restarted.send(t.text('Toyota Camry 70'))
  }
  expect(f.searches).toHaveLength(3)
  expect(f.all('getForumTopicIconStickers')).toEqual([])
  expect(f.all('editForumTopic')).toEqual([])
})

test('no naming permission from a group, foreign sender, General, reply, or unobserved topic',async () => {
  const f = topicFixture(), {post,send} = f.start(), t = thread(40), general = thread(1)
  const group = {type:'supergroup' as const,id:-42,title:'Group'}
  await post({...t.created,chat:group})
  await post({...t.created,from:{...t.created.from,id:90}})
  await post(general.created)
  f.behavior.answer = 'Что найти?'
  await send({...t.text('Тест'),chat:group})
  await send({...t.text('Тест'),reply_to_message:{...t.created,reply_to_message:undefined}})
  await send({...t.text('Тест'),message_thread_id:undefined,is_topic_message:undefined})
  await send(general.text('Тест'))
  await post(t.created)
  await send({...t.text('Тест'),from:{...t.created.from,id:91}})
  await send({...t.text('Тест'),business_connection_id:'separate-chat'})
  expect(f.models).toHaveLength(6)
  expect(JSON.stringify(f.models)).not.toContain('topic_name')
  expect(f.all('getForumTopicIconStickers')).toEqual([])
  expect(f.all('editForumTopic')).toEqual([])
})

test('a greeting leaves the topic open; a meaningful clarification names it without exposing the header',async () => {
  const f = topicFixture(), {post,send} = f.start(), t = thread(15)
  await post(t.created)
  await send(t.text('/start'))
  f.behavior.answer = 'Что найти?'
  await send(t.text('Привет'))
  expect(f.all('editForumTopic')).toEqual([])
  f.behavior.answer = '[[topic:💻 Ноутбук для учёбы]]\nКакой бюджет?'
  await send(t.text('Помоги выбрать ноутбук для учёбы'))
  expect(f.all('editForumTopic')).toEqual([{chat_id:77,message_thread_id:15,name:'💻 Ноутбук для учёбы'}])
  expect(f.all('sendRichMessage').at(-1)?.rich_message?.html).toBe('<p>Какой бюджет?</p>')
  expect(f.store.load('tg-77:77:15').history.at(-1)?.content).toBe('Какой бюджет?')
  expect(f.models).toHaveLength(2)
  expect(f.searches).toEqual([])
})

test('manual name wins during Gemini; the service event does not replace or get coalesced with pending text',async () => {
  const f = topicFixture(), {post,dispatch} = f.start(), t = thread(61)
  const model = f.hold('model')
  await post(t.created)
  await post(t.text('Toyota Camry'))
  await model.reached
  await post(t.text('Первое уточнение'))
  await post(t.edited({name:'Мой выбор'}))
  await post(t.text('Последнее уточнение'))
  model.release()
  await dispatch.drain()
  expect(f.searches.map(s=>s.userWant)).toEqual(['Toyota Camry','Последнее уточнение'])
  expect(f.all('editForumTopic')).toEqual([])
  expect(JSON.stringify(f.models[1]?.tools)).not.toContain('topic_name')
})

test('the first in-flight request wins over refinements, including a coalesced message',async () => {
  const f = topicFixture(), {post,dispatch} = f.start(), t = thread(25)
  const model = f.hold('model')
  await post(t.created)
  await post(t.text('Toyota Camry 70'))
  await model.reached
  f.behavior.topic = '🏢 В Бишкеке'
  await post(t.text('С пробегом'))
  await post(t.text('В Бишкеке'))
  model.release()
  await dispatch.drain()
  expect(f.searches.map(s=>s.userWant)).toEqual(['Toyota Camry 70','В Бишкеке'])
  expect(f.all('editForumTopic')).toEqual([{chat_id:77,message_thread_id:25,name:'Toyota Camry 70',
    icon_custom_emoji_id:'9876543210123456789'}])
})

test('late sticker lookup cannot overwrite a manual icon, even after the catalog is delivered',async () => {
  const f = topicFixture(), {post,dispatch} = f.start(), t = thread(41)
  const icons = f.hold('getForumTopicIconStickers'), sent = f.hold('sendRichMessage')
  await post(t.created)
  await post(t.text('Camry 70'))
  await Promise.all([icons.reached,sent.reached])
  await post(t.edited({icon_custom_emoji_id:'987'}))
  sent.release(); icons.release()
  await dispatch.drain()
  expect(f.all('sendRichMessage')).toHaveLength(2)
  expect(f.all('editForumTopic')).toEqual([])
},1300)

test('a refused sticker lookup falls back to the generated emoji; an edit refusal never retries on refinement',async () => {
  const f = topicFixture(), {post,send} = f.start(), a = thread(80), b = thread(90)
  f.behavior.fail = 'getForumTopicIconStickers'
  await post(a.created)
  await send(a.text('Camry 70'))
  f.behavior.fail = 'editForumTopic'
  await post(b.created)
  await send(b.text('Camry 70'))
  f.behavior.fail = ''
  await send(b.text('В Бишкеке'))
  expect(f.all('editForumTopic')).toEqual([80,90].map(message_thread_id => ({chat_id:77,message_thread_id,name:'🚗 Toyota Camry 70'})))
  expect(f.all('sendRichMessage')).toHaveLength(6)
  expect(f.models).toHaveLength(3)
})

for (const topic of ['🚗 https://example.org','🏠 t.me','🚗 0555 12 34 56 авто','📱 +996700123456','🚗 /start',
  '🚗 Машина\u202e xyz','🚗 🚗 Camry',{name:'Мой заголовок'},undefined]) {
  test(`untrusted or absent topic ${JSON.stringify(topic)} cannot break or repeat the search`,async () => {
    const f = topicFixture(), {post,send} = f.start(), t = thread(70)
    f.behavior.topic = topic
    await post(t.created)
    await send(t.text('Camry 70'))
    expect(f.all('editForumTopic')).toEqual([])
    expect(f.searches.map(s=>s.userWant)).toEqual(['Camry 70'])
    expect(f.all('sendRichMessage')).toHaveLength(2)
    expect(f.models).toHaveLength(1)
  })
}
