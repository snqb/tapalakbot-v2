import type { Card, Collection, Progress, Spec } from '../domain'
import { comparable, normalizeCurrency, parseBudget, textPrice } from './budget'
import { kgsBounds, type KgsBounds } from './fx'
import { fetchPage, normalize, probe, type Page, type PageRequest } from './provider'
import { InteractivePolicy } from './interactive'
export { probe, parseBudget }

export const rentalCategories: Record<string, number> = {
  'Аренда офисов': 2068, 'Аренда складов': 2065, 'Аренда магазинов': 2066,
  'Аренда ресторанов и кафе': 2067, 'Аренда помещений под гостиничный бизнес': 2069,
  'Аренда цехов и производственных помещений': 2071, 'Аренда бутиков': 7248,
  'Аренда павильонов': 7249, 'Аренда салонов красоты': 8036,
  'Аренда медицинских помещений': 8037, 'Аренда спортивных помещений и танцевальных залов': 8040,
  'Аренда учебных помещений': 8042, 'Аренда массажных кабинетов': 13260,
}

type OnStablePrefix = (spec: Spec, prefix: Card[]) => void
export function collectInteractive(input: Spec, progress?: Progress, signal?: AbortSignal, onStable?: OnStablePrefix) {
  return collectWithPolicy(input, progress, { signal }, new InteractivePolicy(input), onStable)
}
type Lane = {
  query?: string; categoryId?: number; discovery?: boolean
  page: number; active: boolean; visited: Set<string>
  failed: boolean; succeeded: boolean; truncated: boolean
  total?: number; pending?: Promise<Result>[]
}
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
export function collect(input: Spec, progress?: Progress, options: { categoryId?: number; limit?: number; signal?: AbortSignal } = {}): Promise<{ spec: Spec; candidates: Card[]; collection: Collection }> {
  return collectWithPolicy(input, progress, options)
}

async function collectWithPolicy(input: Spec, progress: Progress | undefined, options: { categoryId?: number; limit?: number; signal?: AbortSignal }, policy?: InteractivePolicy, onStable?: OnStablePrefix): Promise<{ spec: Spec; candidates: Card[]; collection: Collection }> {
  options.signal?.throwIfAborted()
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
  let limit = policy ? 1000 : Math.min(200, Math.max(1, Math.floor(options.limit ?? 200)))
  const perPage = policy?.pageSize ?? 200
  let rounds = 0
  const seen = new Set((input.excludedIds ?? []).map(String)), candidates: Card[] = []
  let pages = 0, fxUnavailableSkipped = 0, overflow = false
  // One discovery lane, then ordered local filtering. Null remembers a
  // failed conversion without looking up the rate again for each listing.
  let fx: KgsBounds | null | undefined
  const converted = async () => await kgsBounds(currency!, min, max, options.signal) ?? null
  const hasBudget = min != null || max != null
  const inRange = (value: number, lo: number | null | undefined, hi: number | null | undefined) => (lo == null || value >= lo) && (hi == null || value <= hi)
  // Rentals and monitoring keep their own non-speculative schedules.
  const prefetch = policy && !input.rentalCategory ? new AbortController() : undefined
  const signal = prefetch && options.signal ? AbortSignal.any([options.signal, prefetch.signal])
    : prefetch?.signal ?? options.signal
  async function readPage(lane: Lane, page: number): Promise<Result> {
    const req: PageRequest = { query: lane.query, categoryId: lane.categoryId, cityId: input.cityId, page, perPage }
    if (lane.discovery && hasBudget) {
      if (currency !== 'KGS' && fx === undefined) fx = await converted()
      signal?.throwIfAborted()
      const bounds = currency === 'KGS' ? spec : fx
      if (bounds?.priceMin != null) req.priceMin = Math.floor(bounds.priceMin)
      if (bounds?.priceMax != null) req.priceMax = Math.ceil(bounds.priceMax)
    }
    try { return { lane, page: await fetchPage(req, signal) } }
    catch { return { lane } }
  }
  function nextPage(lane: Lane, width: number) {
    if (!prefetch || !policy) return readPage(lane, lane.page)
    // Only speculate on advertised pages. Even if a later page finishes
    // first, a gap, error or repeated page still terminates this lane.
    const queue = lane.pending ??= []
    const advertised = Math.ceil((lane.total ?? 0) / perPage)
    const last = Math.max(lane.page, Math.min(advertised, policy.maxPages, lane.page + width - 1))
    for (let page = lane.page + queue.length; page <= last; page++) queue.push(readPage(lane, page))
    return queue.shift()!
  }
  function hasMore(page: Page, number: number) {
    return page.hasMore || (page.total != null && page.items.length > 0 && page.total > number * perPage)
  }

  async function collectRound() {
    const active = lanes.filter(lane => lane.active).slice(0, policy ? 24 - pages : undefined)
    const results: Result[] = []
    // Pending reads on exhausted lanes still count against both limits.
    // With two live lanes we can read two pages each only if a gap on
    // either one leaves enough calls for the other to reach its last page.
    let width = 1, advance = false
    if (prefetch && policy) {
      const unused = lanes.reduce((n, lane) => n + (lane.active ? 0 : lane.pending?.length ?? 0), 0)
      const remaining = 24 - pages - unused
      const depth = policy.windowSize(candidates.length, rounds, limit)
      if (active.length === 1) width = Math.min(depth, 4 - unused, remaining)
      else if (depth > 1 && remaining >= 2 * active.length) {
        if (active.length === 2 && remaining >= policy.maxPages - rounds + 2) width = 2
        else advance = true
      }
    }
    async function read(lane: Lane) {
      const result = await nextPage(lane, width)
      const page = result.page
      // No spare requests: only start a confirmed continuation while
      // waiting for slower peers. Commit pages in the original order.
      if (advance && policy && page && !signal?.aborted && lane.page < policy.maxPages && hasMore(page, lane.page)
          && page.items.some(row => row.id != null && !lane.visited.has(String(row.id)))) {
        lane.pending = [readPage(lane, lane.page + 1)]
      }
      return result
    }
    // Interactive rentals have at most three keywords plus the category.
    // Only the category waits for the rate. Promise.all preserves lane order.
    const parallel = policy ? 4 : 3
    for (let i = 0; i < active.length; i += parallel) {
      results.push(...await Promise.all(active.slice(i, i + parallel).map(read)))
      options.signal?.throwIfAborted()
    }
    for (const { lane, page } of results) {
      pages++
      if (!page) { lane.failed = true; lane.active = false; continue }
      lane.succeeded = true
      lane.total = page.total
      const oldSize = lane.visited.size
      for (const row of page.items) if (row.id != null) lane.visited.add(String(row.id))
      policy?.observe(page.items, lane.page)
      policy?.observeLane(lanes.indexOf(lane), lane.visited.size - oldSize, page.items.length)
      const more = hasMore(page, lane.page)
      lane.active = more && lane.page < (policy?.maxPages ?? 5) && lane.visited.size > oldSize
      if (more && !lane.active) lane.truncated = true
      lane.page++
    }
    progress?.(`Просмотрено страниц Lalafo: ${pages}…`)
    const tagged = (result: Result) => (result.page?.items ?? []).map((row, index) => ({ row, lane: result.lane, index }))
    const category = results.find(r => r.lane.discovery)
    const keywords = results.filter(r => !r.lane.discovery).map(tagged)
    const rows = category ? interleave([tagged(category), interleave(keywords)]) : interleave(keywords)
    for (const { row, lane, index } of rows) {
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
          if (fx === undefined) {
            fx = await converted()
            options.signal?.throwIfAborted()
          }
          if (!fx) { fxUnavailableSkipped++; continue }
          if (!inRange(kgs, fx.priceMin, fx.priceMax)) continue
          card.budgetComparison = { price: kgs, currency: 'KGS', priceMin: fx.priceMin, priceMax: fx.priceMax, asOf: fx.asOf }
        } else continue
        if (quote) card.budgetTextEvidence = quote.quote
      }
      if (candidates.length === limit) { overflow = true; break }
      candidates.push(card)
      policy?.add(card, row, lanes.indexOf(lane), (lane.page - 2) * perPage + index)
    }
    if (policy) limit = policy.target(candidates.length, ++rounds)
  }

  progress?.('Собираю объявления с Lalafo…')
  try {
    while (lanes.some(lane => lane.active) && candidates.length < limit && !overflow && (!policy || pages < 24)) {
      if (onStable && policy && candidates.length > 200) onStable(spec, policy.stablePrefix(lanes))
      await collectRound()
    }
  } finally {
    prefetch?.abort()
  }
  const rawIds = new Set<string>()
  for (const lane of lanes) for (const id of lane.visited) rawIds.add(id)
  const collection: Collection = { raw: rawIds.size, failedQueries: lanes.filter(l => l.failed).length, truncated: overflow || candidates.length > limit || lanes.some(l => l.active || l.truncated), fxUnavailableSkipped, pages, queries: lanes.length }
  if (!lanes.some(l => l.succeeded)) throw new Error('All Lalafo queries failed')
  return { spec, candidates: policy ? policy.result(limit) : candidates, collection }
}
