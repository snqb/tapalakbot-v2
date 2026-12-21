import { inspect, safeImage } from '../advice/vision'
import type { Card, Progress, Spec } from '../domain'
import { select, type OnMatch } from './index'
import { BatchSlots } from './runner'

// One image per request: observations cannot migrate to a neighbouring listing.
// A detail inspection by the buyer can still check the second image separately.
function targets(cards: Card[], ambiguous?: Card) {
  const selected = new Map<Card, string>()
  const used = new Set<string>()
  function add(card: Card) {
    const url = card.images.find(safeImage)
    if (!url || used.has(url)) return
    selected.set(card, url)
    used.add(url)
  }
  if (ambiguous) add(ambiguous)
  for (const card of cards) {
    if (selected.size === 3) break
    add(card)
  }
  return selected
}

async function observe(card: Card, url: string, stop: AbortSignal) {
  const photo = await inspect({ ...card, images: [url] }, 'Тип предмета, модель, заметные особенности и повреждения.', undefined, stop)
  if (photo.status !== 'ok' || !photo.observations.length) return card
  return { ...card, visualEvidence: photo }
}

// While Gemini reads a handful of photos, JEV handles the rest. No second
// decision on the same card, and never more than three JEV requests in flight.
export async function review(
  spec: Spec, candidates: Card[], ambiguous?: Card, progress?: Progress, signal?: AbortSignal, onMatch?: OnMatch,
) {
  signal?.throwIfAborted()
  const images = targets(candidates, ambiguous)
  if (!images.size) return { ...await select(spec, candidates, progress, signal, undefined, onMatch), candidates }
  const slots = new BatchSlots()
  const stops = [slots.controller.signal, AbortSignal.timeout(7000)]
  if (signal) stops.push(signal)
  const stop = AbortSignal.any(stops)
  const start = Date.now()
  const rest = candidates.filter(card => !images.has(card))
  progress?.('Сверяю фотографии с объявлениями…')
  const photos = Promise.all(Array.from(images, ([card, url]) => observe(card, url, stop)))
    .then(async inspected => {
      const final = await select(spec, inspected, undefined, signal, slots, onMatch)
      return { inspected, final }
    })
  const text = select(spec, rest, rest.length ? progress : undefined, signal, slots, onMatch)
  try {
    const [{ inspected, final }, original] = await Promise.all([photos, text])
    signal?.throwIfAborted()
    const byId = new Map(inspected.map(card => [card.id, card]))
    const verified = candidates.map(card => byId.get(card.id) ?? card)
    const matches = new Map([...original.cards, ...final.cards].map(card => [card.id, card]))
    const cards = verified.flatMap(card => matches.get(card.id) ?? [])
      .sort((a, b) => (b.decision.rank ?? 0) - (a.decision.rank ?? 0))
    const a = original.selection, b = final.selection
    return { candidates: verified, cards, selection: {
      inputCount: candidates.length, photoCount: inspected.filter(card => card.visualEvidence).length,
      acceptedCount: a.acceptedCount + b.acceptedCount, uncertainCount: a.uncertainCount + b.uncertainCount,
      rejectedCount: a.rejectedCount + b.rejectedCount, durationMs: Date.now() - start,
      costUsd: a.costUsd == null && b.costUsd == null ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0),
    } }
  } catch (error) {
    slots.controller.abort(error)
    await Promise.allSettled([photos, text])
    throw error
  }
}
