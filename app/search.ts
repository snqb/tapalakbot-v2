import { enrich } from './comparison'
import { kgs, type Card, type Match, type Results, type Search, type Selection } from './domain'
import { collect } from './market'
import { select } from './selection'

function plausible(cards: Match[]) {
  const all: number[] = [], direct: number[] = []
  for (const card of cards) {
    const price = kgs(card)
    if (price === null) continue
    all.push(price)
    if (card.decision.fit === 'direct') direct.push(price)
  }
  if (all.length < 5) return cards
  const sample = (direct.length >= 4 ? direct : all).sort((a,b) => a - b)
  const middle = sample.length >> 1
  const median = sample.length % 2 ? sample[middle] : (sample[middle - 1] + sample[middle]) / 2
  if (median < 1000 || all.every(price => price >= median / 10)) return cards
  const kept = cards.filter(card => (kgs(card) ?? Infinity) >= median / 10)
  return (cards.length - kept.length) * 3 > cards.length ? cards : kept
}

export function reconcile(matches: Match[], selection: Selection) {
  const cards = plausible(matches)
  const acceptedCount = cards.reduce((n,c) => n + Number(c.decision.fit === 'direct'), 0)
  return { cards, selection: {
    ...selection, acceptedCount, uncertainCount: cards.length - acceptedCount,
    rejectedCount: selection.inputCount - cards.length,
  } }
}

export const search: Search = async (request, progress, signal) => {
  const { spec, candidates, collection } = await collect(request, progress, { signal })
  const selected = await select(spec, candidates, progress, signal)
  if (!selected.cards.length && (collection.failedQueries || collection.fxUnavailableSkipped)) {
    throw new Error('Incomplete marketplace response')
  }
  return { spec, candidates, collection, ...reconcile(selected.cards, selected.selection) }
}

// Monitoring uses the feed as-is; a background subscription must not fan out into detail reads.
export const interactiveSearch: Search = async (request, progress, signal) => {
  const results = await search(request, progress, signal)
  if (results.spec.compareBy?.length && results.cards.length) {
    progress?.('Сверяю характеристики в объявлениях…')
    await enrich(results.cards, results.spec.compareBy, signal)
  }
  return results
}

// Inspection can add evidence, never a replacement price, link, decision or listing.
export async function reselect(results: Results, inspected: Card[]): Promise<Results> {
  const sources = new Map(results.candidates.map(card => [card.id, card]))
  const changes = new Map<string, Card>()
  for (const { id, visualEvidence } of inspected) {
    const source = sources.get(id)
    if (!source || !visualEvidence || changes.has(id)) throw new Error('Invalid inspection')
    changes.set(id, { ...source, visualEvidence })
  }
  const { cards } = await select(results.spec, [...changes.values()])
  const accepted = new Map(results.cards.filter(card => !changes.has(card.id)).map(card => [card.id, card]))
  for (const card of cards) {
    const params = results.cards.find(previous => previous.id === card.id)?.comparisonParams
    if (params) card.comparisonParams = params
    accepted.set(card.id, card)
  }
  const candidates = results.candidates.map(card => changes.get(card.id) ?? card)
  const matches = candidates.flatMap(card => accepted.get(card.id) ?? [])
  return { ...results, candidates, ...reconcile(matches, results.selection) }
}
