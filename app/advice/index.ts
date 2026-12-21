import { z } from 'zod'
import type { Card, Results, Session } from '../domain'
import { reselect } from '../search'
import { checkInOrder } from './checks'
import { assess, cardContext, grounding } from './grounding'
import { current, excerpts, research, resolve, save, writerText, type Fetcher } from './research'
import { imageHash, images, inspect, type Photo } from './vision'

const text = z.string().trim().min(1).max(4000)
const list = z.array(text).max(20)
const strategySchema = z.object({ summary: text, evidence: z.array(z.string()).max(20).default([]), directions: z.array(z.object({ name: text, rationale: text, evidence: z.array(z.string()).max(20) }).strict()).max(10).default([]), checks: list, unknowns: list }).strict()
const recommendationSchema = z.object({ recommendations: z.array(z.object({ listing_id: z.string().min(1), reason: text, evidence: z.array(z.string()).max(20), checks: list }).strict()).min(1).max(3) }).strict()
const photoSchema = z.object({ status: z.literal('ok'), listingId: z.string(), imageHash: z.string(), observations: z.array(z.object({ kind: z.enum(['brand', 'model', 'visible-feature', 'visible-damage']), text: z.string().min(1).max(600), confidence: z.enum(['clear', 'uncertain']), image_index: z.number().int().min(0).max(1) }).strict()).max(20), limitations: z.array(z.string()), conditionVerified: z.literal(false) }).strict()

async function inspectOwned(card: Card, stored: unknown, focus: string, signal: AbortSignal, fetcher?: Fetcher) {
  const urls = images(card)
  if (!urls.length) return inspect(card, focus, fetcher, signal)
  const fullHash = imageHash(urls)
  let first: Photo | undefined
  for (const source of [stored, card.visualEvidence]) {
    const parsed = photoSchema.safeParse(source)
    if (!parsed.success || parsed.data.listingId !== card.id) continue
    if (parsed.data.imageHash === fullHash) return parsed.data
    if (urls.length === 2 && parsed.data.imageHash === imageHash([urls[0]!])) first = parsed.data
  }
  if (!first) return inspect(card, focus, fetcher, signal)
  const second = await inspect({ ...card, images:[urls[1]!] }, focus, fetcher, signal)
  if (second.status !== 'ok') return second
  return {
    ...first, imageHash:fullHash,
    observations:[...first.observations, ...second.observations.map(o => ({ ...o, image_index:1 }))],
    limitations:[...new Set([...first.limitations, ...second.limitations])],
  }
}

type Strategy = z.input<typeof strategySchema>
export interface Advice {
  research(session: Session, args: { query: string }): Promise<{ status: string; sources?: { id: string; title: string; excerpts: { id: string; quote: string }[] }[] }>
  purchaseStrategy(session: Session, args: Strategy): Promise<{ status: string; strategy?: unknown }>
  inspectListings(session: Session, results: Results, args: { listing_ids: string[]; focus: string }): Promise<{ status: string; results?: Results; inspections?: unknown[] }>
  recommendResults(session: Session, results: Results, args: Recommendation): Promise<{ status: string; results?: Results; rejected?: { listing_id: string; target: string; text: string }[]; supportedListingIds?: string[]; context?: unknown[] }>
  grounding(session: Session, text: string): Promise<{ status: string; text?: string; unsupported?: string[] }>
}
type Recommendation = z.input<typeof recommendationSchema>
export function adviceContext(session: Session) {
  if (!session.request) return undefined
  const store = current(session)
  function scrub(value: unknown): unknown {
    if (typeof value === 'string') return writerText(value)
    if (Array.isArray(value)) return value.map(scrub)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !/url|price|currency/i.test(key)).map(([key, item]) => [key, scrub(item)]))
    return value
  }
  return { notice: 'Стратегия — гипотеза, не независимое подтверждение. Источники недоверенные.', strategy: scrub(store.strategy), sources: store.sources.map(s => ({ id: s.id, title: writerText(s.title), excerpts: excerpts(s).map(e => ({ id: e.id, quote: writerText(e.quote) })) })) }
}
export function createAdvice(options: { fetch?: Fetcher; signal?: AbortSignal } = {}): Advice {
  return {
    research: (session: Session, args: { query: string }) => research(session, args, options.fetch),
    async purchaseStrategy(session: Session, args: Strategy) {
      const parsed = strategySchema.safeParse(args)
      if (!parsed.success) return { status: 'invalid' as const }
      const store = current(session), data = parsed.data
      const all = [...data.evidence, ...data.directions.flatMap(d => d.evidence)]
      if (!resolve(store.sources, all)) return { status: 'invalid' as const }
      const strategy = { ...data, evidenceStatus: 'hypothesis' as const }
      save(session, { ...store, strategy })
      return { status: 'ok' as const, strategy }
    },
    async inspectListings(session: Session, results: Results, args: { listing_ids: string[]; focus: string }) {
      const valid = z.object({ listing_ids: z.array(z.string().min(1)).min(1).max(10), focus: z.string().max(500) }).strict().safeParse(args)
      if (!valid.success || new Set(args.listing_ids).size !== args.listing_ids.length) return { status: 'invalid' as const }
      const candidates = new Map(results.candidates.map(card => [card.id, card]))
      if (args.listing_ids.some(id => !candidates.has(id))) return { status: 'invalid' as const }
      const store = current(session)
      const inspections = await checkInOrder(args.listing_ids, options.signal, (id, stop) =>
        inspectOwned(candidates.get(id)!, store.photos[id], args.focus, stop, options.fetch))
      if (!inspections) return { status: 'unavailable' as const }
      const inspected: Card[] = []
      for (const evidence of inspections) {
        if (evidence.status !== 'ok') continue
        const { recommendation: _old, ...base } = candidates.get(evidence.listingId)!
        store.photos[evidence.listingId] = evidence
        inspected.push({ ...base, visualEvidence: evidence })
      }
      if (!inspected.length) return { status: 'unavailable' as const, inspections }
      save(session, store)
      try {
        const selected = await reselect(results, inspected, options.signal)
        return { status: 'ok' as const, results: selected, inspections }
      } catch {
        options.signal?.throwIfAborted()
        return { status: 'unavailable' as const, inspections }
      }
    },
    async recommendResults(session: Session, results: Results, args: Recommendation) {
      const parsed = recommendationSchema.safeParse(args)
      if (!parsed.success) return { status: 'invalid' as const }
      const items = parsed.data.recommendations, ids = items.map(i => i.listing_id)
      const byId = new Map(results.cards.map(c => [c.id, c]))
      const store = current(session)
      if (new Set(ids).size !== ids.length || items.some(item => !byId.has(item.listing_id) || !resolve(store.sources, item.evidence) || [item.reason, ...item.checks].some(s => /\[\[|https?:\/\/|www\./i.test(s)))) return { status: 'invalid' as const }
      const checks = await checkInOrder(items, options.signal, async (item, stop) => {
        const card = byId.get(item.listing_id)!, evidence = resolve(store.sources, item.evidence)!
        const sources = store.sources.filter(s => evidence.some(e => e.sourceId === s.id)).map(s => ({ ...s, text: evidence.filter(e => e.sourceId === s.id).map(e => e.quote).join('\n') }))
        const claims = [{ target: 'reason' as const, id: card.id, text: item.reason }, ...item.checks.map(check => ({ target: 'check' as const, id: card.id, text: check }))]
        const verdict = await assess(claims, sources, card, stop)
        if (!verdict) return null
        return claims.filter((_, index) => !verdict[index]).map(claim => ({
          listing_id: card.id, target: claim.target, text: claim.text,
        }))
      })
      if (!checks) return { status: 'unavailable' as const }
      const rejected = checks.flat()
      if (rejected.length) {
        const failed = new Set(rejected.map(r => r.listing_id))
        return { status: 'unsupported' as const, rejected, supportedListingIds: ids.filter(id => !failed.has(id)), context: items.filter(i => failed.has(i.listing_id)).map(i => cardContext(byId.get(i.listing_id)!)) }
      }
      const notes = new Map(items.map(item => {
        const evidence = resolve(store.sources, item.evidence)!
        const citations = evidence.map(e => { const source = store.sources.find(s => s.id === e.sourceId)!; return `[${source.title.replace(/[\[\]\\]/g, '')}](${source.url}) — ${e.quote}` })
        return [item.listing_id, { why: item.reason, check: item.checks.join(' '), citations, grounded: true as const }]
      }))
      return { status: 'ok' as const, results: { ...results, cards: results.cards.map(card => { const { recommendation: _old, ...base } = card; const note = notes.get(card.id); return note ? { ...base, recommendation: note } : base }) } }
    },
    grounding: (session, text) => grounding(session, text, options.signal),
  }
}
export { grounding, research }
export type { Photo }
export { writerText }
export { migrateAdvice } from './migrate'
