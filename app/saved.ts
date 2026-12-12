import type { Match } from './domain'
import type { Store } from './store'
import { offers } from './catalog'
import { type Chat, type View, unsupported, token } from './telegram'
import * as ui from './ui'

type Panel = { id:number; expires:number; view:View }
const expires = () => Date.now() + 30 * 60_000

export class Saved {
  private details = new Map<number, Panel & { card: Match; number:number; fields?:string[]; noImages:boolean }>()
  private list?: Panel & { cards: Match[]; start:number; end:number; back:number[] }

  async show(chat:Chat, store:Store) {
    const cards = store.favorites(chat.owner.id)
    const view = ui.favorites(cards, token())
    this.list = { id:await chat.send(view), view, cards, start:0, end:view.end, back:[], expires:expires() }
  }
  async open(chat:Chat, store:Store, card:Match, number:number, fields?:string[]) {
    const saved = !!store.db.query('SELECT 1 FROM favorites WHERE owner=? AND listing=?').get(chat.owner.id,card.id)
    const key = token()
    let view = ui.detail(card,number,key,saved,fields)
    let id:number
    let noImages = false
    try { id = await chat.send(view) }
    catch (error) {
      if (!card.images.length || !unsupported(error)) throw error
      noImages = true
      view = ui.detail({ ...card, images:[] },number,key,saved,fields)
      id = await chat.send(view)
    }
    this.details.set(id,{ card, number, fields, id, view, noImages, expires:expires() })
    if (this.details.size > 16) this.details.delete(this.details.keys().next().value!)
  }
  async click(chat:Chat, store:Store, id:number, payload:string) {
    const [kind,,action,number] = payload.split(':')
    const panel = kind === 'd' ? this.details.get(id) : this.list
    if (!panel || panel.id !== id || panel.expires < Date.now() || !offers(panel.view,payload)) return false
    if (kind === 'd') {
      const item = this.details.get(id)!
      if (action === 'share') return {url:item.card.url,number:item.number}
      if (action !== 'save' && action !== 'remove') return false
      const save = action === 'save'
      store.favorite(chat.owner.id,item.card,save)
      const view = ui.detail(item.noImages ? {...item.card,images:[]} : item.card,item.number,token(),save,item.fields)
      await chat.edit(id, view)
      this.details.set(id,{ ...item, view, expires:expires() })
      if (this.list) await this.showUpdated(chat, store)
      return true
    }
    const { cards, start, end, back } = this.list!
    if (action === 'n') {
      const index = Number(number) - 1
      if (!(index >= start && index < end)) return false
      await this.open(chat, store, cards[index], index+1)
    } else if (action === 'compare') {
      const items = cards.slice(start,end)
      const widget = chat.owner.userId === chat.owner.chatId && ui.compareWidget(items,start)
      if (widget) {
        try {
          const message = await chat.api.sendWidget(chat.owner.chatId, widget.html,
            { caption:widget.caption, message_thread_id:chat.owner.threadId })
          return message.message_id > 0
        } catch (error) { if (!unsupported(error)) throw error }
      }
      await chat.send(ui.compareFallback(items,start))
    } else {
      const next = action === 'next' ? end : back.at(-1)
      if (next == null || next >= cards.length) return false
      const view = ui.favorites(cards,token(),next)
      await chat.edit(id,view)
      this.list = { id, cards, start:next, end:view.end, view, expires:expires(),
        back:action === 'next' ? [...back,start] : back.slice(0,-1) }
    }
    return true
  }
  private async showUpdated(chat:Chat, store:Store) {
    const { id, start:previous, back:history } = this.list!
    this.list = undefined
    const cards = store.favorites(chat.owner.id)
    const back = history.slice()
    let start = previous
    while (start && start >= cards.length) start = back.pop() ?? 0
    const view = ui.favorites(cards, token(), start)
    try {
      await chat.edit(id,view)
      this.list = { id, cards, view, expires:expires(), start, end:view.end, back }
    } catch { /* The saved item is durable even when the old list message was deleted. */ }
  }
}
