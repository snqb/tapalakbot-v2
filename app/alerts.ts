import type { Manage, Session } from './domain'
import { offers, type AlertOrigin } from './catalog'
import { type Chat, plain, token, type View } from './telegram'
import { trackingDraft, trackingEnabled, type DraftSettings } from './ui/tracks'
import { parseBudget, WatchSettings, type SavedReturn } from './watch-settings'

type Draft = AlertOrigin & DraftSettings
export type WatchReturn = SavedReturn | {revision:string; expires:number; taskId:string}

export class Alerts {
  private draft?: {data:Draft; owner:string; id:number; view:View; expires:number; revision:string; offerPro:boolean}
  private saved = new WatchSettings()

  async open(chat:Chat, origin:AlertOrigin, pro:boolean, sales=false) {
    const offerPro = sales && chat.owner.chatId === chat.owner.userId
    this.saved.leaveInput()
    await this.renderDraft(chat,{...origin,step:'review',minutes:pro ? 15 : 1440,directOnly:true},pro,offerPro)
  }
  current(watch:WatchReturn, session:Session) {
    if (watch.expires <= Date.now()) return false
    if ('trackId' in watch) return !!this.saved.current(watch)
    return watch.taskId === session.request?.taskId && this.draft?.revision === watch.revision
  }
  async resume(chat:Chat, watch:WatchReturn, session:Session) {
    if (!this.current(watch,session)) return false
    if ('trackId' in watch) return this.saved.resume(chat,watch)
    const d=this.draft!
    if (d.owner !== chat.owner.id) return false
    await this.renderDraft(chat,{...d.data,step:'review',minutes:15},true,false)
    return true
  }
  async show(chat:Chat, manage:Manage, pro:boolean, sales:boolean) {
    this.leaveInput()
    await this.saved.show(chat,manage,pro,sales)
  }
  leaveInput() {
    if (this.draft && this.draft.data.step !== 'review') this.draft = undefined
    this.saved.leaveInput()
  }
  private async renderDraft(chat:Chat, data:Draft, pro:boolean, offerPro:boolean, id?:number, error=false) {
    const revision = token(), view = trackingDraft(data,pro,revision,offerPro,error)
    if (id !== undefined) await chat.edit(id,view)
    this.draft = {id:id ?? await chat.send(view),owner:chat.owner.id,data,view,expires:Date.now()+30*60_000,revision,offerPro}
  }
  async input(chat:Chat, text:string, pro:boolean, session:Session, sales:boolean) {
    const d=this.draft
    if (!d || d.owner !== chat.owner.id || d.data.step === 'review') return this.saved.input(chat,text,pro,session,sales)
    if (d.expires <= Date.now()) {
      this.draft = undefined
      await chat.send(plain('Черновик устарел. Уведомления не включены. Откройте «Следить» под подборкой.'))
      return true
    }
    const data = {...d.data}
    if (data.step === 'budget') {
      const patch = parseBudget(text)
      if (patch) data.spec = {...data.spec,...patch,budgetOverride:true}
      else { await this.renderDraft(chat,data,pro,d.offerPro,d.id,true); return true }
    } else {
      const minutes = Number(text)
      if (!/^\d+$/.test(text) || minutes < (pro ? 15 : 1440) || minutes > 43200) {
        await this.renderDraft(chat,data,pro,d.offerPro,d.id,true); return true
      }
      data.minutes = minutes
    }
    await this.renderDraft(chat,{...data,step:'review'},pro,d.offerPro,d.id)
    return true
  }
  async click(chat:Chat, session:Session, manage:Manage, id:number, payload:string, pro:boolean, sales:boolean) {
    const [kind,,action] = payload.split(':')
    if (kind === 't') {
      const result = await this.saved.click(chat,session,id,payload,pro,sales)
      if (result && this.draft?.data.step !== 'review') this.draft = undefined
      return result
    }
    const d=this.draft
    if (!d || d.owner !== chat.owner.id || d.id !== id || d.expires <= Date.now() || !offers(d.view,payload)) return false
    this.saved.leaveInput()
    const req=session.request, data={...d.data}
    if (action === 'fast') {
      if (req?.taskId !== data.taskId || (!pro && (!sales || chat.owner.chatId !== chat.owner.userId))) return false
      // The receipt returns to review. Neither checkout nor a receipt enables alerts.
      await this.renderDraft(chat,{...data,step:'review',minutes:pro ? 15 : data.minutes},pro,d.offerPro,id)
      if (pro) return true
      const {revision,expires} = this.draft!
      return {revision,expires,taskId:data.taskId} satisfies WatchReturn
    }
    if (action === 'cancel') {
      this.draft = undefined
      await chat.edit(id,plain('Уведомления не включены.'))
    } else if (action === 'enable') {
      const spec = {...data.spec,budgetCurrency:data.spec.budgetCurrency ?? 'KGS'}
      const result = manage({...spec,action:'create',minutes:data.minutes,directOnly:data.directOnly,seedIds:data.seedIds})
      if (!result.track || result.error) {
        await this.renderDraft(chat,data,pro,d.offerPro,id)
        await chat.send(plain('Проверьте частоту и число активных подписок в /track. Лимиты — в /pro.'))
        return true
      }
      this.draft = undefined
      if (req?.taskId === data.taskId) Object.assign(req,{trackingId:result.track.id,trackingEnabled:true,
        priceMin:spec.priceMin,priceMax:spec.priceMax,budgetCurrency:spec.budgetCurrency,budgetOverride:true})
      await chat.edit(id,trackingEnabled(result.track))
    } else {
      data.step = action === 'budget' || action === 'interval' ? action : 'review'
      if (action === 'fit') data.directOnly = !data.directOnly
      if (action === 'any') data.spec = {...data.spec,priceMin:null,priceMax:null,budgetOverride:true}
      if (/^m\d+$/.test(action)) data.minutes = Number(action.slice(1))
      await this.renderDraft(chat,data,pro,d.offerPro,id)
    }
    return true
  }
}
