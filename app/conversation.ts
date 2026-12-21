import type { Reservation } from './commerce/quota'
import { turn } from './agent'
import { catalogText, cleanSeller } from './agent/state'
import { Activity, type Chat, plain, escape } from './telegram'
import type { Manage, Reply, Search, Session, TopicHint } from './domain'
import { Catalog } from './catalog'
import type { Plans, PlanPanel } from './plans'
import { interactiveSearch } from './search'
import type { Saved } from './saved'
import type { Store } from './store'
import { fitsRich } from './ui/base'

export type Engine = { turn:typeof turn; search:Search }
const unavailable = 'Не удалось проверить объявления. Это не значит, что вариантов нет. Попробуйте ещё раз чуть позже.'

function* checked(reply:Reply) {
  let html = ''
  for (const paragraph of (reply.text ?? '').split(/\n\s*\n/)) {
    const block = plain(paragraph).html
    if (html && !fitsRich(html + block)) { yield {html}; html = '' }
    html += block
  }
  for (const source of reply.sources ?? []) {
    if (!URL.canParse(source.url) || !['https:', 'http:'].includes(new URL(source.url).protocol)) continue
    const url = escape(source.url).replaceAll('"','&quot;')
    const block = `<blockquote>${escape(source.quote)}</blockquote><p><a href="${url}">${escape(source.title)}</a></p>`
    if (!fitsRich(html + block)) { yield {html}; html = '' }
    html += block
  }
  if (html) yield {html}
}

export class Conversation {
  catalog?: Catalog
  activity?: Activity
  constructor(readonly engine: Engine = { turn, search:interactiveSearch }) {}

  async run(chat:Chat, text:string, session:Session, manage:Manage, plans:Plans, panel:PlanPanel, saved:Saved,
            store:Store, onTopic?:TopicHint) {
    const { userId } = chat.owner
    const activity = this.activity = new Activity(chat)
    const signal = AbortSignal.any([activity.controller.signal, AbortSignal.timeout(150_000)])
    const previous = session.request, previousAdvice = session.advice
    const history = session.history, previousCatalog = this.catalog
    const task = previous?.taskId
    const cached = this.catalog?.evidence(task)
    const visible = this.catalog?.visible(task) ?? []
    let hold: Reservation | null = null
    let delivered = false
    const metered:Search = async (spec, progress) => {
      signal.throwIfAborted()
      hold = plans.commerce.reserve(userId)
      if (!hold) throw Object.assign(new Error('Daily search limit'), { name:'QuotaError' })
      const result = await this.engine.search(spec, progress, signal)
      signal.throwIfAborted()
      return result
    }
    activity.progress('Разбираюсь в запросе…')
    try {
      let reply: Reply
      try {
        reply = await this.engine.turn({ text, session, visible, cached, manage, signal,
          search:metered, progress:activity.progress, onTopic })
      } finally {
        await activity.finish()
        this.activity = undefined
      }
      signal.throwIfAborted()
      if (reply.unavailable) {
        await chat.send(plain(unavailable))
        return
      }
      if (reply.text && (reply.sources?.length || !reply.results || catalogText(reply.results) !== reply.text)) {
        for (const view of checked(reply)) await chat.send(view)
        delivered = true
      }
      if (reply.results && session.request) {
        const request = session.request
        const start = !hold && cached ? this.catalog?.created : undefined
        this.catalog = new Catalog(reply.results, request.taskId, start)
        const recommendations = await this.catalog.deliver(chat, session)
        delivered = true
        for (const card of recommendations) await saved.open(chat, store, card, card.number, request.compareBy)
        request.shown = request.shown.map(row => ({ ...row, title:cleanSeller(row.title) }))
        this.settle(hold,reply.results.cards.length > 0)
        hold = null
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'QuotaError') await panel.show(chat, plans, 'pro', text)
      else if (signal.aborted) await chat.send(plain(activity.controller.signal.aborted ? 'Поиск остановлен.' : unavailable))
      else throw error
    } finally {
      // Keep confirmed groups on a partial send, not an invisible replacement task.
      if (!delivered) session.history = history
      if (hold && (this.catalog === previousCatalog || !session.request?.shown.length)) {
        this.catalog = previousCatalog
        session.request = previous
        session.advice = previousAdvice
      }
      if (previousCatalog !== this.catalog) previousCatalog?.retire()
      this.settle(hold)
    }
  }

  private settle(hold: Reservation | null, nonempty?: boolean) {
    if (nonempty === undefined) hold?.release()
    else hold?.commit(nonempty)
  }
}
