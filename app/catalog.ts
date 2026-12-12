import { kgs, type Match, type Results, type Session, type Spec, type Visible } from './domain'
import { page, emptyResult } from './ui'
import { type Chat, rejected, unsupported, token, type View } from './telegram'

export type AlertOrigin = { taskId:string; spec:Spec; seedIds:string[] }
type Mode = 'asc' | 'desc' | 'fit'
type Cursor = {
  token:string; cards:Match[]; start:number; end:number; history:number[]
  menu:boolean; sort:Mode; view:View
}
type Group = {
  id:number; offset:number; legacy:boolean; source:Match[]; current:Cursor
  pending?: { action:string; cursor:Cursor }
}
const searchTTL = 30 * 60_000
const numbersTTL = 2 * 60 * 60_000

function sorted(cards: Match[], mode:Mode) {
  return [...cards].sort((a,b) => {
    if (mode === 'fit') return (b.decision.rank ?? 0) - (a.decision.rank ?? 0)
    const left = kgs(a), right = kgs(b)
    if (left === null || right === null) return Number(left === null) - Number(right === null)
    return mode === 'asc' ? left - right : right - left
  })
}

export function offers(view: View, action: string) {
  return Boolean(view.keyboard?.inline_keyboard.some(row => row.some(btn => 'callback_data' in btn && btn.callback_data === action)))
}

// Each message is a separate document. Only a confirmed edit (or a callback proving
// Telegram displayed the proposed keyboard) is allowed to change number bindings.
export class Catalog {
  private groups: Group[] = []
  private empty?: { id:number; token:string }
  private rows: Visible[] = []
  private shownAt = 0
  constructor(private results: Results, readonly taskId:string, readonly created = Date.now()) {}

  evidence(task?:string) {
    return this.taskId === task && Date.now() - this.created < searchTTL ? this.results : undefined
  }
  visible(task?:string) {
    return this.taskId === task && Date.now() - this.shownAt < numbersTTL ? this.rows : []
  }
  expire(now:number) {
    if (now - this.created >= searchTTL && this.results.candidates.length) {
      this.groups = []
      this.results = { ...this.results, candidates: [], cards: [] }
    }
  }
  private sync(session: Session) {
    const rows:Visible[] = []
    for (const { offset, current, pending } of this.groups) {
      if (pending && pending.action !== 'menu') continue
      for (let i = current.start; i < current.end; i++) rows.push({ ...current.cards[i], number:offset + i + 1 })
    }
    this.rows = rows
    this.shownAt = Date.now()
    if (session.request?.taskId === this.taskId) {
      session.request.shown = rows.map(({ id, number, title }) => ({ id, number, title }))
    }
  }
  private render(cards:Match[], start:number, offset:number, history:number[], legacy:boolean, sort:Mode = 'asc', menu = false):Cursor {
    const key = token()
    const view = page(cards, start, offset, key, this.results, sort, menu, history.length > 0, legacy)
    if (view.end <= start || view.end > cards.length) throw new Error('Invalid page')
    return { cards, start, end:view.end, history, token:key, sort, menu, view }
  }
  async deliver(chat:Chat, session:Session) {
    const recommendations: Visible[] = []
    this.sync(session)
    if (!this.results.cards.length) {
      const key = token()
      this.empty = { id:await chat.send(emptyResult(this.results, key)), token:key }
      return recommendations
    }
    let offset = 0
    for (const fit of ['direct','possible']) {
      const source = this.results.cards.filter(c => c.decision.fit === fit)
      if (!source.length) continue
      const cards = sorted(source, 'asc')
      let legacy = false, current = this.render(cards, 0, offset, [], false), id:number
      try { id = await chat.send(current.view) }
      catch (error) {
        if (!unsupported(error)) throw error
        legacy = true
        current = this.render(cards, 0, offset, [], true)
        id = await chat.send(current.view, true)
      }
      this.groups.push({ id, offset, source, legacy, current })
      this.sync(session)
      cards.forEach((card,i) => {
        if (card.recommendation?.grounded) recommendations.push({ ...card, number:offset + i + 1 })
      })
      offset += source.length
    }
    return recommendations
  }
  private propose(group:Group, action:string) {
    const { offset, current, legacy } = group
    const { start, end, cards, history, sort, menu } = current
    if (action === 'menu') return this.render(cards, start, offset, history, legacy, sort, !menu)
    if (action === 'next' && end < cards.length) return this.render(cards, end, offset, [...history, start], legacy, sort)
    if (action === 'back' && history.length) return this.render(cards, history.at(-1)!, offset, history.slice(0,-1), legacy, sort)
    if (action === 'asc' || action === 'desc' || action === 'fit') return this.render(sorted(group.source, action), 0, offset, [], legacy, action)
  }
  async click(chat: Chat, session:Session, id:number, data:string): Promise<Visible | AlertOrigin | boolean> {
    if (!this.evidence(session.request?.taskId)) return false
    const [, key, action, number] = data.split(':')
    const origin = () => ({ taskId:this.taskId, spec:this.results.spec, seedIds:this.results.cards.map(c => c.id) })
    if (this.empty?.id === id && data === `r:${this.empty.token}:bell`) return origin()
    const group = this.groups.find(g => g.id === id)
    if (!group) return false
    if (group.pending?.cursor.token === key && offers(group.pending.cursor.view, data)) {
      group.current = group.pending.cursor
      group.pending = undefined
      this.sync(session)
    }
    if (group.current.token !== key || !offers(group.current.view, data)) return false
    if (group.pending && group.pending.action !== action) return false
    if (action === 'bell') return origin()
    if (action === 'n') return this.rows.find(row => row.number === Number(number)) ?? false
    const cursor = group.pending?.cursor ?? this.propose(group, action)
    if (!cursor) return false
    try {
      await chat.edit(id, cursor.view, action === 'menu', group.legacy)
      group.current = cursor
      group.pending = undefined
    } catch (error) {
      if (!rejected(error)) group.pending = { action, cursor }
      return false
    } finally { this.sync(session) }
    return true
  }
}
