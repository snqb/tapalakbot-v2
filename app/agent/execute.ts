import type { Results, Spec, Track, TrackCommand, TurnContext } from '../domain'
import { createAdvice, type Advice } from '../advice'
import { resolveBudget } from './budget'
import { catalogText, rememberSearch, safePreview, safeSellerData } from './state'
import type { ToolName } from './schemas'

type SearchInput = { user_want: string; queries: string[]; price_min?: number | null; price_max?: number | null;
  price_currency?: string | null; city_id?: number | null; rental_category?: string | null; compare_by?: string[];
  clear_budget?: boolean; new_request: boolean; continue_after_search?: boolean }
type TrackingInput = SearchInput & { action: TrackCommand['action']; id?: number; minutes?: number }
type RejectInput = { quote: string; numbers?: number[]; all_shown?: boolean }

// A watch's delivery preferences and timestamps are not search constraints.
function searchSpec(track: Track): Spec {
  const { id, enabled, minutes, directOnly, lastCheckedAt, revision, effectiveEnabled, effectiveMinutes, scheduleRevision, ...spec } = track
  return spec
}

export class Executor {
  results?: Results
  terminal = false
  searched = false
  changed = false
  usedAdvice = false
  private researchTask?: string
  evidenceIds = new Set<string>()
  readonly advice: Advice
  constructor(readonly ctx: TurnContext) {
    this.results = ctx.cached
    this.advice = createAdvice({ signal: ctx.signal })
  }

  async run(name: ToolName, input: unknown): Promise<unknown> {
    this.ctx.signal?.throwIfAborted()
    const start = Date.now()
    const statuses: Partial<Record<ToolName, string>> = { reject_results: 'Обновляю выбор…', tracking: 'Проверяю подписку…',
      research: 'Смотрю источники…', purchase_strategy: 'Собираю стратегию…', inspect_listings: 'Смотрю фотографии…',
      recommend_results: 'Собираю рекомендации…' }
    if (statuses[name]) this.ctx.progress(statuses[name]!)
    if (['research', 'purchase_strategy', 'inspect_listings', 'recommend_results'].includes(name)) this.usedAdvice = true
    try {
      const result = await this.execute(name, input)
      const status = result && typeof result === 'object' && 'status' in result ? result.status : undefined
      const ok = (!status || status === 'ok' || status === 'recorded') && !(result && typeof result === 'object' && 'error' in result && result.error)
      console.info(JSON.stringify({ event: 'agent.tool', tool: name, status, ok, latencyMs: Date.now() - start }))
      return result
    } catch (error) {
      console.info(JSON.stringify({ event: 'agent.tool', tool: name, ok: false, latencyMs: Date.now() - start }))
      if (error instanceof Error && (error.name === 'QuotaError' || error.name === 'AbortError')) throw error
      if (name === 'search' || name === 'refine_budget') throw error
      return { status: 'unavailable', error: 'Не удалось выполнить действие. Не считай его выполненным и не повторяй без новых данных.' }
    }
  }

  private async execute(name: ToolName, input: unknown): Promise<unknown> {
    const { ctx } = this
    if (name === 'refine_budget') {
      const request = ctx.session.request
      if (!request?.queries.length) return {status:'clarification',error:'Уточните, что искать в этом бюджете.'}
      const {price_min, price_max, price_currency, clear_budget, continue_after_search} = input as SearchInput
      return this.execute('search', {
        user_want:request.userWant, queries:request.queries, new_request:false,
        price_min, price_max, price_currency, clear_budget, continue_after_search,
      })
    }
    if (name === 'search') {
      if (this.searched) return { status: 'invalid', error: 'Поиск уже выполнен в этом ходе.' }
      const args = input as SearchInput
      // Research can already have started this turn's new task and bound citations to it.
      const researched = this.researchTask !== undefined && this.researchTask === ctx.session.request?.taskId
      const previous = args.new_request && !researched ? undefined : ctx.session.request
      const standalone = !args.continue_after_search && !this.usedAdvice &&
        (args.new_request || (!ctx.session.request && !ctx.session.history.some(m => m.role === 'user')))
      const budget = resolveBudget(ctx.text, previous, args)
      if ('clarification' in budget) return { status: 'clarification', text: budget.clarification }
      const spec: Spec = { userWant: standalone ? ctx.text : args.user_want, queries: args.queries,
        ...budget, cityId: args.city_id === undefined ? (previous?.cityId !== undefined ? previous.cityId : ctx.session.cityId ?? null) : args.city_id,
        rentalCategory: args.rental_category === undefined ? previous?.rentalCategory : args.rental_category,
        compareBy: args.compare_by ?? previous?.compareBy, excludedIds: previous?.excludedIds ?? [],
        feedback: previous?.feedback ?? [], allowRentalLeads: !!(args.rental_category === undefined ? previous?.rentalCategory : args.rental_category) }
      this.searched = true
      const results = await ctx.search(spec, ctx.progress, ctx.signal)
      ctx.signal?.throwIfAborted()
      this.changed = true
      this.results = results
      rememberSearch(ctx.session, results.spec, results, !previous)
      if (!args.continue_after_search) { this.terminal = true; return { status: 'ok', text: catalogText(results) } }
      return safePreview(results)
    }
    if (name === 'reject_results') {
      const args = input as RejectInput
      const request = ctx.session.request
      if (!request) return { status: 'no_request' }
      if (!args.quote.trim() || !ctx.text.includes(args.quote)) return { status: 'invalid', error: 'Нужна дословная цитата отказа из текущего сообщения.' }
      const selected = args.all_shown ? ctx.visible : (args.numbers ?? []).map(n => ctx.visible.find(card => card.number === n))
      if (!selected.length || selected.some(card => !card)) return { status: 'invalid', error: 'Укажите номера из последнего подтверждённого списка.' }
      request.excludedIds = [...new Set([...(request.excludedIds ?? []), ...selected.map(card => card!.id)])]
      request.feedback = [...(request.feedback ?? []), args.quote]
      return { status: 'recorded', count: selected.length }
    }
    if (name === 'tracking') {
      const args = input as TrackingInput
      const request = ctx.session.request
      if (args.action === 'list') return ctx.manage({ action: 'list' })
      const id = args.id ?? (args.action !== 'create' ? request?.trackingId : undefined)
      if (args.action !== 'create' && id === undefined) return { status: 'clarification', error: 'Уточните, какую подписку изменить.' }
      const linked = !!request && !args.new_request && (args.action === 'create' || id === request.trackingId)
      const base = args.action === 'update' ? ctx.manage({ action: 'list' }).tracks.find(track => track.id === id) : linked ? request : undefined
      const cmd: TrackCommand = { action: args.action, ...(id === undefined ? {} : { id }), ...(args.minutes === undefined ? {} : { minutes: args.minutes }) }
      if (args.action === 'create' || args.action === 'update') {
        const budget = resolveBudget(ctx.text, base, args)
        if ('clarification' in budget) return { status: 'clarification', text: budget.clarification }
        Object.assign(cmd, budget)
        if (args.user_want !== undefined || base?.userWant !== undefined) cmd.userWant = args.user_want ?? base?.userWant
        if (args.queries !== undefined || base?.queries !== undefined) cmd.queries = args.queries ?? base?.queries
        if (args.city_id !== undefined) cmd.cityId = args.city_id
        else if (base?.cityId !== undefined) cmd.cityId = base.cityId
        if (args.rental_category !== undefined) cmd.rentalCategory = args.rental_category
        else if (base?.rentalCategory !== undefined && cmd.userWant === base.userWant &&
          JSON.stringify(cmd.queries) === JSON.stringify(base.queries)) cmd.rentalCategory = base.rentalCategory
        if (base?.excludedIds !== undefined) cmd.excludedIds = base.excludedIds
        if (base?.feedback !== undefined) cmd.feedback = base.feedback
        if (base?.compareBy !== undefined) cmd.compareBy = base.compareBy
        if (base?.allowRentalLeads !== undefined) cmd.allowRentalLeads = base.allowRentalLeads
        if (args.action === 'create' && linked) cmd.seedIds = request.poolIds
      }
      const result = ctx.manage(cmd)
      if (!result.error && result.track && linked && request) {
        if (args.action === 'stop') {
          delete request.trackingId
          request.trackingEnabled = false
        } else {
          request.trackingId = result.track.id
          request.trackingEnabled = result.track.enabled
          if (args.action === 'update') Object.assign(request, searchSpec(result.track))
        }
      } else if (!result.error && result.track && args.action === 'create') {
        const { id: trackId, enabled } = result.track
        ctx.session.request = { ...searchSpec(result.track), taskId: crypto.randomUUID(), trackingId: trackId, trackingEnabled: enabled, poolIds: [], knownIds: [], shown: [] }
        delete ctx.session.advice
        this.results = undefined
      }
      return { ...result, action: args.action, ...(args.action === 'stop' && !result.error && result.track ? { track: { ...result.track, enabled: false } } : {}) }
    }
    if (name === 'research') {
      const args = input as { query: string; user_want: string; new_request: boolean }
      if (args.new_request || !ctx.session.request) {
        ctx.session.request = { userWant: args.user_want, queries: [], taskId: crypto.randomUUID(), poolIds: [], knownIds: [], shown: [] }
        delete ctx.session.advice
        this.researchTask = ctx.session.request.taskId
        this.results = undefined
      }
      return this.advice.research(ctx.session, { query: args.query })
    }
    if (name === 'purchase_strategy') {
      const args = input as { summary: string; evidence: string[]; checks: string[]; unknowns: string[] }
      const result = await this.advice.purchaseStrategy(ctx.session, args)
      if (result.status === 'ok') for (const id of args.evidence) this.evidenceIds.add(id)
      return result
    }
    if (!this.results || !ctx.session.request) return { status: 'stale', error: 'Полный пул недоступен. Для новой подборки сначала выполните поиск.' }
    if (name === 'inspect_listings') {
      const args = input as { listing_ids: string[]; focus: string }
      const owned = new Set([...ctx.session.request.knownIds, ...ctx.session.request.poolIds])
      if (new Set(args.listing_ids).size !== args.listing_ids.length || args.listing_ids.some(id => !owned.has(id))) return { status: 'invalid', error: 'Нужны уникальные ID из текущего поиска.' }
      const selected = await this.advice.inspectListings(ctx.session, this.results, args)
      if (selected.results) {
        this.results = selected.results
        this.changed = true
        ctx.session.request.poolIds = selected.results.cards.map(card => card.id)
      }
      return { status: selected.status, inspections: safeSellerData(selected.inspections), ...(selected.results ? { selection: safePreview(selected.results) } : {}) }
    }
    const args = input as { recommendations: { listing_id: string; reason: string; evidence: string[]; checks: string[] }[] }
    const accepted = new Set(this.results.cards.map(card => card.id))
    if (new Set(args.recommendations.map(r => r.listing_id)).size !== args.recommendations.length || args.recommendations.some(r => !accepted.has(r.listing_id))) return { status: 'invalid', error: 'Допустимы только уникальные принятые ID.' }
    const result = await this.advice.recommendResults(ctx.session, this.results, args)
    if (result.results) { this.results = result.results; this.changed = true }
    if (result.status === 'ok') for (const recommendation of args.recommendations) for (const id of recommendation.evidence) this.evidenceIds.add(id)
    return { status: result.status, rejected: result.rejected, supportedListingIds: result.supportedListingIds, context: safeSellerData(result.context) }
  }
}
