import { kgs, type Match } from './domain'
import { detailParams } from './market/provider'
import { parameters, requested } from './ui/facts'

// Optional display data never becomes selection, recommendation or photo evidence.
export async function enrich(cards:Match[], compareBy?:string[], signal?:AbortSignal) {
  const fields = requested(compareBy)
  if (!fields.length || !cards.length) return
  const missing = cards.filter(card => {
    const known = parameters(card)
    return fields.some(field => !known.has(field))
  })
  if (!missing.length) return
  const groups = ['direct','possible'].map(fit => missing.filter(c => c.decision.fit === fit)
    .sort((a,b) => (kgs(a) ?? Infinity) - (kgs(b) ?? Infinity)))
  const order: Match[] = []
  for (let i = 0; i < Math.max(groups[0].length,groups[1].length); i++) {
    for (const group of groups) if (group[i]) order.push(group[i])
  }
  const deadline = AbortSignal.timeout(9000)
  const stop = signal ? AbortSignal.any([signal,deadline]) : deadline
  let next = 0
  async function worker() {
    while (!stop.aborted && next < order.length) {
      const card = order[next++]
      const params = await detailParams(card.id,stop).catch(() => undefined)
      if (params) card.comparisonParams = params
    }
  }
  await Promise.all(Array.from({length:Math.min(4,order.length)},worker))
  signal?.throwIfAborted()
}
