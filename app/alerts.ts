import type { Manage, Session, Spec, Track } from './domain'
import { offers, type AlertOrigin } from './catalog'
import { type Chat, plain, token, type View } from './telegram'
import * as ui from './ui'

type Draft = AlertOrigin & { minutes:number; step:'review'|'budget'|'interval' }
type Binding = { id:number; view:View; expires:number }
const expires = () => Date.now() + 30 * 60_000

export type WatchReturn = { revision:string; expires:number } & ({ taskId:string } | { trackId:number })

// A list can outlive a conversational edit, a pause or deletion. Re-read the
// owned schedule, not just its displayed title, at each payment/action boundary.
function activeTrack(manage:Manage, item:Track) {
  if (item.scheduleRevision === undefined) return
  const live = manage({action:'list'}).tracks.find(t => t.id === item.id)
  if (live?.effectiveEnabled && live.scheduleRevision === item.scheduleRevision) return live
}

function budget(text:string): Partial<Spec> | undefined {
  const units = text.match(/\$|USD|доллар(?:ов|а)?|KGS|сом(?:ов|а)?/giu) ?? []
  const currencies = new Set(units.map(u => /\$|USD|доллар/iu.test(u) ? 'USD' : 'KGS'))
  if (currencies.size > 1) return
  const value = units.reduce((s,u) => s.replace(u,''), text).trim().toLowerCase()
  if (value === 'без ограничений') return { priceMin:null, priceMax:null }
  const range = /^(?:от\s+)?([\d\s]+?)\s*(?:[-–—]|до)\s*([\d\s]+)$/.exec(value)
  const single = /^(?:(до|от)\s+)?(\d[\d\s]*)$/.exec(value)
  if (!range && !single) return
  const amount = (s:string) => Number(s.replace(/\s/g,''))
  const priceMin = range ? amount(range[1]) : single![1] === 'от' ? amount(single![2]) : null
  const priceMax = range ? amount(range[2]) : single![1] !== 'от' ? amount(single![2]) : null
  if (![priceMin,priceMax].every(n => n === null || Number.isSafeInteger(n)) ||
      (priceMin !== null && priceMax !== null && priceMin > priceMax)) return
  return { priceMin, priceMax, ...(currencies.size ? { budgetCurrency:[...currencies][0] } : {}) }
}

export class Alerts {
  private draft?: Binding & { data:Draft; revision:string; offerPro:boolean }
  private list?: Binding & { tracks:Track[]; revision:string; manage:Manage; start:number }

  async open(chat:Chat, origin:AlertOrigin, pro:boolean, sales=false) {
    const data:Draft = { ...origin, step:'review', minutes:pro ? 15 : 1440 }
    const offerPro = sales && chat.owner.chatId === chat.owner.userId
    const revision = token()
    const view = ui.trackingDraft(data.spec, data.minutes, pro, revision, data.step, false, offerPro)
    this.draft = { data, id:await chat.send(view), view, expires:expires(), revision, offerPro }
  }
  current(watch:WatchReturn, session:Session) {
    if (watch.expires <= Date.now()) return false
    if ('trackId' in watch) {
      if (this.list?.revision !== watch.revision) return false
      const item = this.list.tracks.find(t => t.id === watch.trackId)
      return !!item && !!activeTrack(this.list.manage,item)
    }
    return watch.taskId === session.request?.taskId && this.draft?.revision === watch.revision
  }
  async resume(chat:Chat, watch:WatchReturn, session:Session) {
    if (!this.current(watch,session)) return false
    if ('trackId' in watch) {
      const list = this.list!
      const item = list.tracks.find(t => t.id === watch.trackId)!
      await this.frequency(chat,list.manage,item,list.start)
      return true
    }
    await this.open(chat,this.draft!.data,true)
    return true
  }
  async show(chat:Chat, manage:Manage, pro:boolean, sales:boolean, message?:number, start=0) {
    const { tracks } = manage({action:'list'})
    const revision = token()
    const mode = pro ? 'pro' : sales && chat.owner.chatId === chat.owner.userId ? 'offer' : 'free'
    const view = ui.trackingList(tracks, revision, start, mode)
    if (message) await chat.edit(message, view)
    this.list = { id:message ?? await chat.send(view), view, tracks, expires:expires(), revision, manage, start }
  }

  private async frequency(chat:Chat, manage:Manage, item:Track, start:number, message?:number) {
    const revision = token()
    const view = ui.trackingFrequency(item,revision,start)
    if (message) await chat.edit(message,view)
    this.list = { id:message ?? await chat.send(view), view, tracks:[item], expires:expires(), revision, manage, start }
  }
  private async revise(chat:Chat, data: Draft, pro:boolean, error=false) {
    const {id,offerPro} = this.draft!
    const revision = token()
    const view = ui.trackingDraft(data.spec, data.minutes, pro, revision, data.step, error, offerPro)
    await chat.edit(id, view)
    this.draft = { id, data, view, expires:expires(), revision, offerPro }
  }
  async input(chat: Chat, text:string, pro:boolean) {
    const d = this.draft
    if (!d || d.expires < Date.now() || d.data.step === 'review') return false
    const data = { ...d.data }
    if (data.step === 'budget') {
      const patch = budget(text)
      if (!patch) { await this.revise(chat, data, pro, true); return true }
      data.spec = { ...data.spec, ...patch, budgetOverride:true }
    } else {
      const minutes = Number(text)
      if (!/^\d+$/.test(text) || minutes < (pro ? 15 : 1440) || minutes > 43200) {
        await this.revise(chat, data, pro, true); return true
      }
      data.minutes = minutes
    }
    await this.revise(chat, { ...data, step:'review' }, pro)
    return true
  }
  async click(chat:Chat, session:Session, manage:Manage, id:number, payload:string, pro:boolean, sales:boolean) {
    const [kind,, action, raw] = payload.split(':')
    const binding = kind === 't' ? this.list : this.draft
    if (!binding || binding.id !== id || binding.expires < Date.now() || !offers(binding.view,payload)) return false
    const req = session.request
    if (kind === 't') {
      if (action === 'page') {
        await this.show(chat, manage, pro, sales, id, Number(raw))
        return true
      }
      const list = this.list!
      const item = list.tracks.find(t => t.id === Number(raw))
      if (!item) return false
      if (action === 'fast' || action === 'frequency' || action.startsWith('m')) {
        const live = activeTrack(manage,item)
        if (!live) return false
        if (action === 'fast' && !pro) {
          if (!sales || chat.owner.userId !== chat.owner.chatId || live.minutes < 1440) return false
          return { revision:list.revision, expires:expires(), trackId:item.id } satisfies WatchReturn
        }
        if (!pro) return false
        if (action === 'frequency' || action === 'fast') {
          await this.frequency(chat,manage,live,list.start,id)
          return true
        }
        const updated = manage({action:'update', id:item.id, minutes:Number(action.slice(1))})
        if (updated.error || !updated.track) return false
        this.list = undefined
        await this.show(chat,manage,pro,sales,id,list.start)
        return true
      }
      if (action === 'stop') {
        const view = ui.trackingStop(item, token())
        await chat.edit(id, view)
        this.list = { ...list, tracks:[item], view, expires:expires(), revision:token() }
        return true
      }
      if (action !== 'pause' && action !== 'resume' && action !== 'confirm') return false
      this.list = undefined
      const result = manage({ action:action === 'confirm' ? 'stop' : action, id:item.id })
      if (result.error) await chat.send(plain('Не получилось изменить подписку. Проверьте лимиты в /pro.'))
      else if (req?.trackingId === item.id) {
        req.trackingEnabled = action === 'resume'
        if (action === 'confirm') delete req.trackingId
      }
      await this.show(chat, manage, pro, sales, id)
      return true
    }
    const data = { ...this.draft!.data }
    if (action === 'fast') {
      if (req?.taskId !== data.taskId) return false
      // Leave interval input before checkout so ordinary messages stay ordinary.
      await this.revise(chat, { ...data, step:'review', minutes:pro ? 15 : data.minutes }, pro)
      if (pro) return true
      const {revision,expires} = this.draft!
      return {revision,expires,taskId:data.taskId} satisfies WatchReturn
    }
    if (action === 'cancel') {
      this.draft = undefined
      await chat.edit(id, plain('Уведомления не включены.'))
    } else if (action === 'enable') {
      const spec = { ...data.spec, budgetCurrency:data.spec.budgetCurrency ?? 'KGS' }
      const result = manage({ ...spec, action:'create', minutes:data.minutes, seedIds:data.seedIds })
      if (!result.track || result.error) {
        await this.revise(chat, data, pro, true)
        await chat.send(plain('Проверьте частоту и число активных подписок в /track. Лимиты — в /pro.'))
        return true
      }
      this.draft = undefined
      if (req?.taskId === data.taskId) {
        req.trackingId = result.track.id
        req.trackingEnabled = true
        req.priceMin = spec.priceMin; req.priceMax = spec.priceMax
        req.budgetCurrency = spec.budgetCurrency
        req.budgetOverride = true
      }
      await chat.edit(id, plain('Уведомления включены. Настройки — в /track.'))
    } else {
      data.step = action === 'budget' || action === 'interval' ? action : 'review'
      if (action === 'any') data.spec = { ...data.spec, priceMin:null, priceMax:null, budgetOverride:true }
      if (/^m\d+$/.test(action)) data.minutes = Number(action.slice(1))
      await this.revise(chat, data, pro)
    }
    return true
  }
}
