import { comparison } from './comparison'
import { kgs, type Card, type Match, type Progress, type Results, type Search, type Selection, type Spec } from './domain'
import { collect } from './market'
import { select, type OnMatch } from './selection'
import { review } from './selection/photos'
import { collectAndScreen, type Screen } from './selection/screen'

function aboveFloor(card: Match, reference: number) {
  return reference < 1000 || (kgs(card) ?? Infinity) >= reference / 10
}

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
  const kept = cards.filter(card => aboveFloor(card, median))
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

// Only interactive searches may fetch missing display fields.
export const interactiveSearch: Search = async (request, progress, signal) => {
  const { spec, collection, shortlist, started } = await collectAndScreen(request, progress, signal)
  const params = comparison(spec.compareBy, signal)
  let onMatch: OnMatch | undefined
  if (params) {
    // Even the highest possible final median cannot exceed the largest
    // price in both pools. Defer cheaper cards until reconciliation.
    let ceiling = 0
    for (const pool of [shortlist.candidates, shortlist.reserve]) {
      if (pool) for (const card of pool) ceiling = Math.max(ceiling, kgs(card) ?? 0)
    }
    onMatch = card => { if (aboveFloor(card, ceiling)) params.offer(card) }
  }
  try {
    const { cards, candidates, selection } = await checkShortlist(spec, shortlist, progress, signal, onMatch)
    if (!cards.length && (collection.failedQueries || collection.fxUnavailableSkipped)) {
      throw new Error('Incomplete marketplace response')
    }
    selection.durationMs = Date.now() - started
    const results = { spec, candidates, collection, ...reconcile(cards, selection) }
    if (params) {
      if (results.cards.length) progress?.('Сверяю характеристики в объявлениях…')
      await params.finish(results.cards)
    }
    return results
  } catch (error) {
    await params?.cancel()
    throw error
  }
}

async function checkShortlist(
  spec: Spec, shortlist: Screen, progress?: Progress, signal?: AbortSignal, onMatch?: OnMatch,
) {
  const { candidates, cards, selection } = await review(spec, shortlist.candidates, shortlist.ambiguous, progress, signal, onMatch)
  // A weak first pass should not be the last word on a large feed. Only cards
  // with full typed decisions become owned candidates for inspection and advice.
  if (shortlist.reserve?.length && selection.acceptedCount < 10) {
    progress?.('Проверяю дополнительные варианты…')
    const extra = await select(spec, shortlist.reserve, undefined, signal, undefined, onMatch)
    candidates.push(...shortlist.reserve)
    cards.push(...extra.cards)
    cards.sort((a, b) => (b.decision.rank ?? 0) - (a.decision.rank ?? 0))
    selection.inputCount += extra.selection.inputCount
    if (extra.selection.costUsd != null) selection.costUsd = (selection.costUsd ?? 0) + extra.selection.costUsd
  }
  if (shortlist.costUsd != null) selection.costUsd = (selection.costUsd ?? 0) + shortlist.costUsd
  return { candidates, cards, selection: { ...selection, screenedCount: shortlist.screenedCount } }
}

// Inspection can add evidence, never a replacement price, link, decision or listing.
export async function reselect(results: Results, inspected: Card[], signal?: AbortSignal): Promise<Results> {
  const sources = new Map(results.candidates.map(card => [card.id, card]))
  const changes = new Map<string, Card>()
  for (const { id, visualEvidence } of inspected) {
    const source = sources.get(id)
    if (!source || !visualEvidence || changes.has(id)) throw new Error('Invalid inspection')
    changes.set(id, { ...source, visualEvidence })
  }
  const { cards } = await select(results.spec, [...changes.values()], undefined, signal)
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
