import type { Card, Spec } from '../domain'

type Row = Record<string, unknown>
type Scored = { card: Card; score: number; order: number }
const minimumDepth = 300
const ranked = (a: Scored, b: Scored) => b.score - a.score || a.order - b.order

function score(position: number, laneCount: number, freshness: number, sponsored: boolean, categoryCount: number, sellerCount: number) {
  return 1 / (1 + position / 100) + 0.35 * freshness - (sponsored ? 0.15 : 0)
    - Math.min(0.3, categoryCount * 0.004) - Math.min(0.35, sellerCount * 0.035) - Math.min(0.2, laneCount * 0.002)
}

function time(value: unknown, now: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const ms = value * 1000
  return ms >= Date.UTC(2000, 0, 1) && ms <= now + 86_400_000 ? ms : undefined
}

/** Retrieval policy only: the collector owns fetching, eligibility and error handling. */
export class InteractivePolicy {
  readonly pageSize: number
  readonly maxPages: number
  private readonly now = Date.now()
  private readonly categories = new Map<string, number>()
  private readonly firstCategories = new Map<string, number>()
  private readonly rankedCategories = new Map<string, number>()
  private readonly sellers = new Map<string, number>()
  private readonly lanes = new Map<number, number>()
  private readonly productivity = new Map<number, { unique: number; rows: number }>()
  private readonly scored: Scored[] = []
  private observations = 0
  private categorized = 0
  private firstCount = 0
  private recent = 0
  private dated = 0
  private bumped = 0
  private readonly rental: boolean

  constructor(spec: Spec) {
    this.rental = !!spec.rentalCategory
    // The rental category lane uses smaller pages; pagination size remains fixed for the run.
    this.pageSize = this.rental ? 50 : 100
    this.maxPages = this.rental ? 20 : 12
  }

  windowSize(eligible: number, rounds: number, limit: number) {
    if (!rounds) return 1
    // Stay conservative near a possible depth cut. Sparse feeds can safely
    // overlap more reads; the collector still decides after each single round.
    const nextCut = eligible < minimumDepth ? minimumDepth : eligible < 600 ? 600 : limit
    const rate = Math.max(1, eligible / rounds)
    return Math.max(1, Math.min(4, Math.ceil((nextCut - eligible) / rate)))
  }

  observe(items: Row[], page: number) {
    for (const row of items) {
      const category = row.category_id == null ? undefined : String(row.category_id)
      if (category) {
        this.categories.set(category, (this.categories.get(category) ?? 0) + 1)
        this.categorized++
        if (page === 1) {
          this.firstCategories.set(category, (this.firstCategories.get(category) ?? 0) + 1)
          this.firstCount++
        }
      }
      const created = time(row.created_time, this.now), updated = time(row.updated_time, this.now)
      if (created != null) {
        this.dated++
        if (this.now - created < 30 * 86_400_000) this.recent++
        if (updated != null && updated - created > 90 * 86_400_000 && this.now - updated < 30 * 86_400_000) this.bumped++
      }
      this.observations++
    }
  }

  observeLane(lane: number, unique: number, rows: number) {
    const previous = this.productivity.get(lane) ?? { unique: 0, rows: 0 }
    previous.unique += unique
    previous.rows += rows
    this.productivity.set(lane, previous)
  }

  target(eligible: number, rounds: number): number {
    if (rounds < 2 || !this.observations) return 1000
    let max = 0, drift = 0
    const laterCount = this.categorized - this.firstCount
    for (const [category, count] of this.categories) {
      max = Math.max(max, count)
      const first = this.firstCategories.get(category) ?? 0
      if (this.firstCount && laterCount) drift += Math.abs(first / this.firstCount - (count - first) / laterCount)
    }
    const concentrated = this.categorized > 0 && max / this.categorized >= 0.7
    const sparse = eligible / this.observations < 0.35
    const stale = this.dated > 0 && (this.recent / this.dated < 0.2 || this.bumped / this.dated > 0.5)
    const diverse = this.categories.size >= 4 && max / this.categorized < 0.55
    if (sparse || stale || diverse || drift / 2 > 0.35) return 1000
    const productive = [...this.productivity.values()].some(lane => lane.rows && lane.unique / lane.rows >= 0.25)
    if (!productive && eligible >= 200) return minimumDepth
    if (this.rental) return 600
    return concentrated ? minimumDepth : 600
  }

  add(card: Card, row: Row, lane: number, position: number) {
    const category = row.category_id == null ? undefined : String(row.category_id)
    const seller = row.user_id == null ? undefined : String(row.user_id)
    const created = time(row.created_time, this.now)
    const age = created == null ? undefined : Math.max(0, (this.now - created) / 86_400_000)
    const freshness = age == null ? 0 : 1 / (1 + age / 30)
    const sponsored = row.is_vip === true || (Array.isArray(row.paid_features) && row.paid_features.length > 0)
    const categoryCount = category ? this.rankedCategories.get(category) ?? 0 : 0
    const sellerCount = seller ? this.sellers.get(seller) ?? 0 : 0
    const laneCount = this.lanes.get(lane) ?? 0
    const value = score(position, laneCount, freshness, sponsored, categoryCount, sellerCount)
    if (category) this.rankedCategories.set(category, categoryCount + 1)
    if (seller) this.sellers.set(seller, sellerCount + 1)
    this.lanes.set(lane, laneCount + 1)
    this.scored.push({ card, score: value, order: this.scored.length })
  }

  // Even a brand-new, unsponsored listing from a new category and seller
  // cannot beat this bound. Ties go to the earlier arrival. A later depth
  // cut must not evict any card already handed to the selector.
  stablePrefix(lanes: { active: boolean; page: number }[]) {
    let ceiling = -Infinity
    lanes.forEach(({ active, page }, lane) => {
      if (active) ceiling = Math.max(ceiling, score((page - 1) * this.pageSize, this.lanes.get(lane) ?? 0, 1, false, 0, 0))
    })
    return this.scored.filter(item => item.score >= ceiling).sort(ranked).slice(0, minimumDepth).map(item => item.card)
  }

  result(limit: number): Card[] {
    this.scored.sort(ranked)
    return this.scored.slice(0, limit).map(item => item.card)
  }
}
