import type { Card, Match, Progress, Selection, Spec } from '../domain'
import { planBatches } from './batch'
import { annotate } from './decision'
import { batchRun, type BatchSlots } from './runner'
import { SelectionUnavailable } from './transport'

export { postJev, SelectionUnavailable } from './transport'

export type OnMatch = (card: Match) => void

export async function select(
  spec: Spec, candidates: Card[], progress?: Progress, signal?: AbortSignal, slots?: BatchSlots, onMatch?: OnMatch,
): Promise<{ cards: Match[]; selection: Selection }> {
  if (typeof spec.userWant !== 'string') throw new SelectionUnavailable('Jev selection requires a full query string')
  if (candidates.length > 200) throw new SelectionUnavailable('Jev selection accepts at most 200 cards')
  if (!candidates.length) return { cards: [], selection: { inputCount: 0, acceptedCount: 0, uncertainCount: 0, rejectedCount: 0, durationMs: 0 } }
  const started = Date.now()
  const bounded = !!(spec.rentalCategory || spec.allowRentalLeads) && (spec.priceMin != null || spec.priceMax != null)
  const budget = spec.priceMin != null || spec.priceMax != null
    ? `\nДействующий бюджет: ${spec.priceMin != null ? `от ${spec.priceMin} ` : ''}${spec.priceMax != null ? `до ${spec.priceMax} ` : ''}${spec.budgetCurrency || 'KGS'}. Не пересчитывай валюту.` : ''
  const batches = planBatches('typesafe/jev-1.13', spec.userWant + budget, candidates, !!(spec.rentalCategory || spec.allowRentalLeads), bounded)
  progress?.(`Проверяю полные объявления: ${candidates.length} шт.…`)
  // Keep ties in source order even when a later batch finishes first.
  const segments: Match[][] = []
  const run = batchRun('detail', progress, signal, slots, (first, end, answers) => {
    const matches = annotate(candidates, answers, spec, bounded, first, end)
    segments[first] = matches
    if (onMatch) for (const card of matches) onMatch(card)
  })
  const { costUsd } = await run.finish(batches, candidates.length)
  const cards = segments.flat().sort((a, b) => (b.decision.rank ?? 0) - (a.decision.rank ?? 0))
  const uncertainCount = cards.filter(card => card.decision.fit === 'possible').length
  return { cards, selection: {
    inputCount: candidates.length, acceptedCount: cards.length - uncertainCount, uncertainCount,
    rejectedCount: candidates.length - cards.length, durationMs: Date.now() - started,
    ...(costUsd == null ? {} : { costUsd }),
  } }
}
