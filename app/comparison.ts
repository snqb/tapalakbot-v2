import { kgs, type Match } from './domain'
import { detailParams } from './market/provider'
import { parameters, requested } from './ui/facts'

function prioritize(missing: Match[]) {
  const groups = ['direct','possible'].map(fit => missing.filter(c => c.decision.fit === fit)
    .sort((a,b) => (kgs(a) ?? Infinity) - (kgs(b) ?? Infinity)))
  const order: Match[] = []
  for (let i = 0; i < Math.max(groups[0].length,groups[1].length); i++) {
    for (const group of groups) if (group[i]) order.push(group[i])
  }
  return order
}

// Display-only data belongs to the accepted match, never the source candidate.
// One queue spans text, photos and the optional reserve. Only unstarted reads
// are reordered when the final price groups become known.
export function comparison(compareBy?: string[], signal?: AbortSignal) {
  const fields = requested(compareBy)
  if (!fields.length) return
  const controller = new AbortController()
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const started = new Set<string>()
  const workers: Promise<void>[] = []
  let queue: Match[] = []
  let next = 0, active = 0

  function missing(card: Match) {
    const known = parameters(card)
    return fields.some(field => !known.has(field))
  }
  async function worker() {
    active++
    while (!stop.aborted && next < queue.length) {
      const card = queue[next++]
      started.add(card.id)
      const params = await detailParams(card.id, stop).catch(() => undefined)
      if (!stop.aborted && params) card.comparisonParams = params
    }
    active--
  }
  function drain() {
    while (!stop.aborted && active < 4 && next < queue.length) workers.push(worker())
  }
  function offer(card: Match) {
    if (stop.aborted || !missing(card)) return
    queue.push(card)
    drain()
  }
  async function finish(cards: Match[]) {
    queue = prioritize(cards.filter(card => !started.has(card.id) && missing(card)))
    next = 0
    const deadline = setTimeout(() => controller.abort(), 9000)
    try {
      drain()
      await Promise.all(workers)
      signal?.throwIfAborted()
    } finally {
      clearTimeout(deadline)
    }
  }
  async function cancel() {
    controller.abort()
    await Promise.allSettled(workers)
  }
  return { offer, finish, cancel }
}
