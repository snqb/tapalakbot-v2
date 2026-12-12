import type { Card, Collection, Progress, Spec } from '../domain'
import { comparable, normalizeCurrency, parseBudget, textPrice } from './budget'
import { kgsBounds, type KgsBounds } from './fx'
import { fetchPage, normalize, probe, type Page, type PageRequest } from './provider'
export { probe, parseBudget }

export const rentalCategories: Record<string, number> = {
  'Аренда офисов': 2068, 'Аренда складов': 2065, 'Аренда магазинов': 2066,
  'Аренда ресторанов и кафе': 2067, 'Аренда помещений под гостиничный бизнес': 2069,
  'Аренда цехов и производственных помещений': 2071, 'Аренда бутиков': 7248,
  'Аренда павильонов': 7249, 'Аренда салонов красоты': 8036,
  'Аренда медицинских помещений': 8037, 'Аренда спортивных помещений и танцевальных залов': 8040,
  'Аренда учебных помещений': 8042, 'Аренда массажных кабинетов': 13260,
}
type Lane = { query?: string; categoryId?: number; discovery?: boolean; page: number; active: boolean; visited: Set<string>; failed: boolean; succeeded: boolean; truncated: boolean }
type Result = { lane: Lane; page?: Page }
function interleave<T>(lists: T[][]): T[] {
  const result: T[] = []
  for (let i = 0, more = true; more; i++) {
    more = false
    for (const list of lists) if (i < list.length) { result.push(list[i]!); more = true }
  }
  return result
}
function queriesWithoutBudget(queries: string[]) {
  return queries.map(q => parseBudget(q).query).filter(Boolean).join(' / ')
}
export async function collect(input: Spec, progress?: Progress, options: { categoryId?: number; limit?: number; signal?: AbortSignal } = {}): Promise<{ spec: Spec; candidates: Card[]; collection: Collection }> {
  const parsed = parseBudget(input.userWant)
  if (parsed.mixed && !input.budgetOverride) throw new Error('Mixed budget currencies')
  const min = input.budgetOverride ? input.priceMin : parsed.priceMin ?? input.priceMin
  const max = input.budgetOverride ? input.priceMax : parsed.priceMax ?? input.priceMax
  const currency = normalizeCurrency(input.budgetCurrency ?? (!input.budgetOverride ? parsed.currency : undefined) ?? 'KGS')
  if ((min != null || max != null) && (!currency || !/^[A-Z]{3}$/.test(currency) || (min != null && max != null && min > max))) throw new Error('Invalid budget')
  const spec: Spec = { ...input, priceMin: min, priceMax: max, ...(min != null || max != null ? { budgetCurrency: currency } : {}) }
  if (input.budgetOverride) spec.userWant = parsed.query || queriesWithoutBudget(input.queries)
  if (!spec.rentalCategory) spec.allowRentalLeads = false
  const queries = [...new Set(input.queries.filter(q => typeof q === 'string').map(q => q.trim()).filter(Boolean))].slice(0, 3)
  if (!queries.length && parsed.query) queries.push(parsed.query)
  const discovery = input.rentalCategory ? rentalCategories[input.rentalCategory] : undefined
  const lanes: Lane[] = queries.map(query => ({ query, categoryId: options.categoryId, page: 1, active: true, visited: new Set(), failed: false, succeeded: false, truncated: false }))
  if (discovery) lanes.unshift({ categoryId: discovery, discovery: true, page: 1, active: true, visited: new Set(), failed: false, succeeded: false, truncated: false })
  if (!lanes.length) throw new Error('Empty marketplace query')
  const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 200)))
  const seen = new Set((input.excludedIds ?? []).map(String)), candidates: Card[] = []
  let pages = 0, fxUnavailableSkipped = 0, overflow = false
  let conversion: Promise<KgsBounds | undefined> | undefined
  const converted = () => conversion ??= kgsBounds(currency!, min, max)
  const hasBudget = min != null || max != null
  const inRange = (value: number, lo: number | null | undefined, hi: number | null | undefined) => (lo == null || value >= lo) && (hi == null || value <= hi)
  const discoveryBounds = discovery && hasBudget ? currency === 'KGS' ? { priceMin: min ?? undefined, priceMax: max ?? undefined } : await converted() : undefined
  progress?.('Собираю объявления с Lalafo…')
  while (lanes.some(lane => lane.active) && candidates.length < limit && !overflow) {
    const active = lanes.filter(lane => lane.active), results: Result[] = []
    for (let i = 0; i < active.length; i += 3) {
      results.push(...await Promise.all(active.slice(i, i + 3).map(async lane => {
        const request: PageRequest = { query: lane.query, categoryId: lane.categoryId, cityId: input.cityId, page: lane.page, perPage: 200 }
        if (lane.discovery && discoveryBounds) {
          if (discoveryBounds.priceMin != null) request.priceMin = Math.floor(discoveryBounds.priceMin)
          if (discoveryBounds.priceMax != null) request.priceMax = Math.ceil(discoveryBounds.priceMax)
        }
        try { return { lane, page: await fetchPage(request, options.signal) } }
        catch { options.signal?.throwIfAborted(); return { lane } }
      })))
    }
    for (const { lane, page } of results) {
      pages++
      if (!page) { lane.failed = true; lane.active = false; continue }
      lane.succeeded = true
      const oldSize = lane.visited.size
      for (const row of page.items) if (row.id != null) lane.visited.add(String(row.id))
      const more = page.hasMore || (page.total != null && page.items.length > 0 && page.total > lane.page * 200)
      lane.active = more && lane.page < 5 && lane.visited.size > oldSize
      if (more && !lane.active) lane.truncated = true
      lane.page++
    }
    progress?.(`Просмотрено страниц Lalafo: ${pages}…`)
    const category = results.find(r => r.lane.discovery)
    const keywords = results.filter(r => !r.lane.discovery).map(r => r.page?.items ?? [])
    const rows = category ? interleave([category.page?.items ?? [], interleave(keywords)]) : interleave(keywords)
    for (const row of rows) {
      const card = normalize(row)
      if (!card || seen.has(card.id)) continue
      seen.add(card.id)
      if (hasBudget) {
        const quote = discovery && input.allowRentalLeads ? textPrice(card) : undefined
        const native = quote ? (quote.currency === currency ? quote.amount : undefined) : comparable(card, currency!)
        if (native != null) { if (!inRange(native, min, max)) continue }
        else if (currency !== 'KGS') {
          const kgs = quote ? (quote.currency === 'KGS' ? quote.amount : undefined) : comparable(card, 'KGS')
          if (kgs == null) continue
          const fx = await converted()
          if (!fx) { fxUnavailableSkipped++; continue }
          if (!inRange(kgs, fx.priceMin, fx.priceMax)) continue
          card.budgetComparison = { price: kgs, currency: 'KGS', priceMin: fx.priceMin, priceMax: fx.priceMax, asOf: fx.asOf }
        } else continue
        if (quote) card.budgetTextEvidence = quote.quote
      }
      if (candidates.length === limit) { overflow = true; break }
      candidates.push(card)
    }
  }
  const rawIds = new Set<string>()
  for (const lane of lanes) for (const id of lane.visited) rawIds.add(id)
  const collection: Collection = { raw: rawIds.size, failedQueries: lanes.filter(l => l.failed).length, truncated: overflow || lanes.some(l => l.active || l.truncated), fxUnavailableSkipped, pages, queries: lanes.length }
  if (!lanes.some(l => l.succeeded)) throw new Error('All Lalafo queries failed')
  return { spec, candidates, collection }
}
