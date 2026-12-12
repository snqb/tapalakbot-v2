import { offers } from './catalog'
import type { Manage, Session, Spec, Track } from './domain'
import { type Chat, plain, token, type View } from './telegram'
import { trackingBudget, trackingDetail, trackingFrequency, trackingList, trackingStop, type TrackMode } from './ui/tracks'

const expires = () => Date.now() + 30 * 60_000
export type SavedReturn = {revision:string; expires:number; trackId:number}
type Context = {tracks:Track[]; manage:Manage; start:number}
type Screen = Context & {owner:string; id:number; view:View; expires:number; revision:string; budgetId?:number}
type Bounds = Pick<Spec,'priceMin'|'priceMax'|'budgetCurrency'>
export function parseBudget(text:string): Bounds | undefined {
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

// Every persisted action reads this conversation's current row. Scans update
// lastCheckedAt independently; only a settings mutation invalidates this view.
function currentTrack(ctx:Context, id:number) {
  const snapshot = ctx.tracks.find(t => t.id === id)
  if (snapshot?.revision === undefined) return
  const live = ctx.manage({action:'list'}).tracks.find(t => t.id === id)
  if (live?.revision === snapshot.revision) return live
}
export class WatchSettings {
  private screen?:Screen
  clear() { this.screen = undefined }
  leaveInput() { if (this.screen?.budgetId !== undefined) this.clear() }

  private async display(chat:Chat, ctx:Context, message:number|undefined, render:(revision:string)=>View, budgetId?:number) {
    const revision = token(), view = render(revision)
    if (message !== undefined) await chat.edit(message,view)
    this.screen = {tracks:ctx.tracks,manage:ctx.manage,start:ctx.start,owner:chat.owner.id,
      id:message ?? await chat.send(view),view,expires:expires(),revision,budgetId}
  }
  async show(chat:Chat, manage:Manage, pro:boolean, sales:boolean, message?:number, start=0, focus?:number) {
    const {tracks} = manage({action:'list'})
    const mode:TrackMode = pro ? 'pro' : sales && chat.owner.chatId === chat.owner.userId ? 'offer' : 'free'
    if (start >= tracks.length) start=0
    const item = focus !== undefined && tracks.length > 1 ? tracks.find(t => t.id === focus) : undefined
    await this.display(chat,{tracks,manage,start},message,key => item
      ? trackingDetail(item,key,mode,start) : trackingList(tracks,key,start,mode))
  }
  current(watch:SavedReturn) {
    const s = this.screen
    if (!s || s.revision !== watch.revision || s.expires <= Date.now()) return
    const t = currentTrack(s,watch.trackId)
    if (t?.effectiveEnabled && t.scheduleRevision !== undefined) return t
  }
  async resume(chat:Chat, watch:SavedReturn) {
    const item = this.current(watch), s=this.screen
    if (!item || s?.owner !== chat.owner.id) return false
    await this.display(chat,s,undefined,key => trackingFrequency(item,key))
    return true
  }
  private async setBudget(chat:Chat, session:Session, s:Screen, t:Track, patch:Bounds, pro:boolean, sales:boolean) {
    const {track,error} = s.manage({action:'update',id:t.id,...patch,budgetCurrency:patch.budgetCurrency ?? t.budgetCurrency ?? 'KGS',budgetOverride:true})
    if (error || !track) {
      await chat.send(plain('Бюджет не изменён. Откройте подписку в /track.'))
    } else if (session.request?.trackingId === t.id) {
      Object.assign(session.request,{priceMin:track.priceMin,priceMax:track.priceMax,budgetCurrency:track.budgetCurrency,budgetOverride:true})
    }
    this.clear()
    await this.show(chat,s.manage,pro,sales,s.id,s.start,t.id)
  }
  async input(chat:Chat, text:string, pro:boolean, session:Session, sales:boolean) {
    const s=this.screen
    if (!s || s.owner !== chat.owner.id || s.budgetId === undefined) return false
    const t=s.expires > Date.now() ? currentTrack(s,s.budgetId) : undefined
    if (!t) {
      this.clear()
      await chat.send(plain('Эти настройки устарели. Бюджет не изменён. Откройте /track.'))
    } else {
      const patch=parseBudget(text)
      if (patch) await this.setBudget(chat,session,s,t,patch,pro,sales)
      else await this.display(chat,s,s.id,key => trackingBudget(t,key,true),t.id)
    }
    return true
  }
  async click(chat:Chat, session:Session, id:number, payload:string, pro:boolean, sales:boolean) {
    const s=this.screen
    if (!s || s.owner !== chat.owner.id || s.id !== id || s.expires <= Date.now() || !offers(s.view,payload)) return false
    const [,,action,raw] = payload.split(':')
    if (action === 'page') {
      await this.show(chat,s.manage,pro,sales,id,Number(raw))
      return true
    }
    const t=currentTrack(s,Number(raw))
    if (!t) return false
    if (action === 'open') await this.show(chat,s.manage,pro,sales,id,s.start,t.id)
    else if (action === 'budget') await this.display(chat,s,id,key => trackingBudget(t,key),t.id)
    else if (action === 'any') await this.setBudget(chat,session,s,t,{priceMin:null,priceMax:null},pro,sales)
    else if (action === 'stop') await this.display(chat,s,id,key => trackingStop(t,key))
    else if (action === 'fast' || action === 'frequency' || /^m\d+$/.test(action)) {
      if (!t.effectiveEnabled || t.scheduleRevision === undefined) return false
      if (!pro) {
        if (action !== 'fast' || !sales || chat.owner.userId !== chat.owner.chatId || t.minutes < 1440) return false
        s.expires = expires()
        return {revision:s.revision,expires:s.expires,trackId:t.id} satisfies SavedReturn
      }
      if (action === 'fast' || action === 'frequency') await this.display(chat,s,id,key => trackingFrequency(t,key))
      else {
        const updated = s.manage({action:'update',id:t.id,minutes:Number(action.slice(1))})
        if (updated.error || !updated.track) return false
        this.clear()
        await this.show(chat,s.manage,pro,sales,id,s.start,t.id)
      }
    } else {
      if (action !== 'fit' && action !== 'pause' && action !== 'resume' && action !== 'confirm') return false
      const result = action === 'fit' ? s.manage({action:'update',id:t.id,directOnly:!t.directOnly})
        : s.manage({action:action === 'confirm' ? 'stop' : action,id:t.id})
      if (result.error || !result.track) {
        await chat.send(plain(action === 'resume' ? 'Не удалось возобновить подписку. Проверьте лимит активных подписок в /pro.' : 'Не удалось изменить подписку. Откройте /track.'))
      } else if (action !== 'fit' && session.request?.trackingId === t.id) {
        session.request.trackingEnabled = action === 'resume'
        if (action === 'confirm') delete session.request.trackingId
      }
      this.clear()
      await this.show(chat,s.manage,pro,sales,id,s.start,action === 'confirm' ? undefined : t.id)
    }
    return true
  }
}
