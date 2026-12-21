import * as ui from './ui'
import { example } from './ui/service'
import { Alerts } from './alerts'
import { Conversation, type Engine } from './conversation'
import type { Manage, Session, TopicHint } from './domain'
import type { Monitor } from './monitor'
import { PlanPanel, type Plans } from './plans'
import { Saved } from './saved'
import type { Store } from './store'
import { apiTimeout, type Chat, escape, plain } from './telegram'

export interface Services {
  plans:Plans
  store:Store
  monitor:Monitor
  engine?:Engine
}

async function prices(chat:Chat, monitor:Monitor, query:string) {
  const route = query ? `search?q=${encodeURIComponent(query)}` : 'categories'
  const response = await monitor.handle(new Request(`http://localhost/prices/${route}`))
  let lines:string[]
  if (query) {
    const { items } = await response.json() as { items:{ title:string; price:number; currency:string; url:string }[] }
    lines = items.filter(i => /^https:\/\/lalafo\.kg\//.test(i.url)).map(i =>
      `<p><a href="${escape(i.url).replaceAll('"','&quot;')}">${escape(i.title)}</a> · ${i.price.toLocaleString('ru')} ${escape(i.currency)}</p>`)
  } else {
    const { categories } = await response.json() as { categories:{ name:string; item_count:number; avg_price:number }[] }
    lines = categories.filter(c => c.item_count && c.avg_price).map(c =>
      `<p>${escape(c.name)} · в среднем <b>${Math.round(c.avg_price).toLocaleString('ru')} сом</b> (${c.item_count} объявлений)</p>`)
  }
  return chat.send({html:'<h2>Цены на Lalafo</h2>' + (lines.join('') || '<p>В сохранённых наблюдениях пока нет данных. Напишите, что найти.</p>')})
}

const oldMenu:Record<string,string> = { 'Новый диалог':'reset', 'Город':'city', 'Отслеживание':'track' }

export class Dialog {
  readonly conversation:Conversation
  private alerts = new Alerts()
  private saved = new Saved()
  panel = new PlanPanel()
  private exampleMessage?:number
  last = Date.now()
  constructor(private svc: Services) { this.conversation = new Conversation(svc.engine) }

  private async welcome(chat:Chat, remaining:number, name?:string, referred=false) {
    const quick = chat.owner.userId === chat.owner.chatId && remaining > 0
    const id = await chat.send(ui.start(name,quick,referred))
    this.exampleMessage = quick ? id : undefined
  }

  async handle(chat:Chat, input:{ text:string; callbackId?:string; messageId:number; name?:string; invited?:boolean },
               onTopic?:TopicHint) {
    const { text, callbackId, messageId, name } = input
    const { plans, store, monitor } = this.svc
    const { userId, id } = chat.owner
    const session = store.load(id)
    const manage:Manage = cmd => monitor.manage(chat.owner,cmd)
    this.last = Date.now()
    const [prefix, ...words] = text.split(/\s+/)
    const [command, target] = prefix.slice(1).split('@')
    if (prefix.startsWith('/') && target && target.toLowerCase() !== plans.username.toLowerCase()) return
    const label = text.replace(/^\p{Extended_Pictographic}\uFE0F?\s+/u,'')
    const action = prefix.startsWith('/') ? command : Object.hasOwn(oldMenu,label) ? oldMenu[label] : undefined
    const arg = words.join(' ')
    const referral = !callbackId && action === 'start' && arg.startsWith('ref_')
    let referred = false
    if (referral) {
      if (userId !== chat.owner.chatId) return
      const returning = store.db.query('SELECT 1 FROM conversations WHERE owner=? OR owner GLOB ? LIMIT 1')
        .get(`tg-${userId}`,`tg-${userId}:*`)
      if (returning) return chat.send(ui.returning())
      referred = plans.commerce.visit(userId,arg)
    }
    const account = plans.commerce.account(userId)
    const {pro,remaining} = account
    try {
      if (input.invited) return await this.welcome(chat,remaining)
      if (referral) return await this.welcome(chat,remaining,name,referred)
      if (callbackId && text === 'nav:example' && this.exampleMessage === messageId && chat.allows(messageId,text)) {
        this.exampleMessage = undefined
        this.alerts.leaveInput()
        // Acknowledge before a real search. Repeated taps must never spend a second slot.
        await chat.api.answerCallbackQuery(callbackId,{},apiTimeout(3000)).catch(() => {})
        if (!remaining) return await this.panel.show(chat,plans,'pro',example)
        return await this.conversation.run(chat,example,session,manage,plans,this.panel,this.saved,store)
      }
      if (callbackId) {
        let ok = false
        try {
          if (userId !== chat.owner.chatId && (text === 'nav:pro' || text === 'nav:invite') && chat.allows(messageId,text)) {
            const page = text === 'nav:pro' ? 'pro' : 'invite'
            await chat.api.sendRichMessage(chat.owner.chatId,
              {html:`<p><a href="https://t.me/${plans.username}?start=${page}">Открыть ${page === 'pro' ? 'тарифы' : 'приглашения'} в личном чате</a></p>`},
              {message_thread_id:chat.owner.threadId,ephemeral_message_parameters:{callback_query_id:callbackId}},
              apiTimeout(3000))
            ok = true
          } else ok = await this.click(chat, session, manage, account, messageId, text, callbackId)
          if (ok && !/^[at]:/.test(text)) this.alerts.leaveInput()
        }
        finally {
          await chat.api.answerCallbackQuery(callbackId,ok ? {} : {
            show_alert:true, text:'Действие недоступно. Откройте последний список или выполните запрос заново.',
          },apiTimeout(3000)).catch(() => {})
        }
        return
      }
      // A shared Pro link is a tariff view, not a request to delete the buyer's search.
      if (action === 'start' && (arg === 'pro' || arg === 'invite')) {
        this.alerts = new Alerts()
        return await this.panel.show(chat,plans,arg)
      }
      if (action === 'start' || action === 'reset') {
        chat.reset()
        this.alerts = new Alerts(); this.saved = new Saved(); this.panel = new PlanPanel()
        this.conversation.catalog?.retire()
        this.conversation.catalog = undefined
        session.history = []; delete session.request; delete session.advice
        return await this.welcome(chat,remaining,name)
      }
      if (action) this.alerts.leaveInput()
      if (action === 'prices') return await prices(chat,monitor,arg)
      if (action) return await this.navigate(chat,session,manage,action === 'tracking' ? 'track' : action,pro)
      if (await this.alerts.input(chat,text,pro,session,!!plans.price)) return
      // Like a single listing number, this is an explicit control. Prose and
      // follow-up requests still belong to the conversation agent.
      const pair = /^[№#]?\s*(\d{1,3})\s+и\s+[№#]?\s*(\d{1,3})$/iu.exec(text)
      if (pair) {
        const request = session.request
        const visible = this.conversation.catalog?.visible(request?.taskId)
        const a = visible?.find(row => row.number === Number(pair[1]))
        const b = visible?.find(row => row.number === Number(pair[2]))
        if (!request || !a || !b) return await chat.send(plain('Для сравнения нужны два номера из текущей выдачи. Проверьте номера или повторите поиск.'))
        if (a.id === b.id) return await chat.send(plain('Это одно объявление. Пришлите два разных номера.'))
        return await chat.send(ui.comparePair(a, b, request))
      }
      if (/^#?\d{1,3}$/.test(text)) {
        const row = this.conversation.catalog?.visible(session.request?.taskId).find(c => c.number === Number(text.replace('#','')))
        if (row) return await this.saved.open(chat,store,row,row.number,session.request?.compareBy)
        if (session.request?.shown.length || text.startsWith('#')) return await chat.send(plain('На текущей странице такого номера нет. Откройте последний список или повторите поиск.'))
      }
      this.exampleMessage = undefined
      this.panel.clearQuery()
      await this.conversation.run(chat,text,session,manage,plans,this.panel,this.saved,store,onTopic)
    } finally {
      this.panel.syncWatch(this.alerts,session)
      store.save(id,session)
    }
  }

  private async navigate(chat:Chat, session:Session, manage:Manage, page:string, pro:boolean) {
    const { plans, store } = this.svc
    switch (page) {
      case 'track': return this.alerts.show(chat,manage,pro,!!plans.price)
      case 'saved': return this.saved.show(chat,store)
      case 'city': return chat.send(ui.city(session.cityId))
      case 'pro': case 'invite': case 'terms': case 'support': case 'paysupport': return this.panel.show(chat,plans,page)
      default: return chat.send(ui.help())
    }
  }
  private async click(chat:Chat, session:Session, manage:Manage, account:ReturnType<Plans['commerce']['account']>,
                      id:number, data:string, callbackId:string) {
    const {pro} = account
    const [kind, cmd] = data.split(':')
    const { store, plans } = this.svc
    if ((kind === 'nav' || kind === 'city') && !chat.allows(id,data)) return false
    if (kind === 'nav') {
      if (cmd === 'example') return false
      await this.navigate(chat,session,manage,cmd,pro)
      return true
    }
    if (data === 'pay:accept') return this.panel.accept(chat,plans,id,this.alerts,session)
    if (kind === 'watch') return pro && this.panel.resumeWatch(chat,this.alerts,session,id,data)
    if (kind === 'city') {
      const city = ui.city(session.cityId).keyboard.inline_keyboard.flat().find(btn => 'callback_data' in btn && btn.callback_data === data)
      if (!city) return false
      session.cityId = cmd === 'all' ? null : Number(cmd)
      if (session.request) session.request.cityId = session.cityId
      await chat.edit(id,plain('Город для поиска: ' + city.text.replace(/^[^\p{L}]+/u,'')))
      return true
    }
    if (kind === 'd' || kind === 'f') {
      const result = await this.saved.click(chat,store,id,data)
      if (typeof result === 'boolean') return result
      const view = ui.shareListing(result.url,result.number,plans.username,account)
      // A private referral link must never fall back to a public group message.
      await chat.api.sendRichMessage(chat.owner.chatId,{html:view.html},{
        message_thread_id:chat.owner.threadId, ephemeral_message_parameters:{callback_query_id:callbackId},
        reply_markup:view.keyboard,
      },apiTimeout(3000))
      return true
    }
    if (kind === 'a' || kind === 't') {
      const result = await this.alerts.click(chat,session,manage,id,data,pro,!!plans.price)
      if (typeof result === 'boolean') return result
      await this.panel.terms(chat,plans.price,result)
      return true
    }
    if (kind !== 'r' || !this.conversation.catalog) return false
    const result = await this.conversation.catalog.click(chat,session,id,data)
    if (typeof result === 'boolean') return result
    if ('seedIds' in result) await this.alerts.open(chat,result,pro,!!plans.price)
    else await this.saved.open(chat,store,result,result.number,session.request?.compareBy)
    return true
  }
}
