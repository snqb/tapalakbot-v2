import type { Card, Match, Progress, Selection, Spec } from '../domain'
import { planBatches } from './batch'
import { annotate } from './decision'
import { postJev, SelectionUnavailable } from './transport'
import { validateResponse, type Answer, type ValidatedResponse } from './validation'

export { postJev, SelectionUnavailable } from './transport'

export async function select(spec: Spec, candidates: Card[], progress?: Progress, signal?: AbortSignal): Promise<{ cards: Match[]; selection: Selection }> {
  if (typeof spec.userWant !== 'string') throw new SelectionUnavailable('Jev selection requires a full query string')
  if (candidates.length > 200) throw new SelectionUnavailable('Jev selection accepts at most 200 cards')
  if (!candidates.length) return { cards: [], selection: { inputCount: 0, acceptedCount: 0, uncertainCount: 0, rejectedCount: 0, durationMs: 0 } }
  const started = Date.now()
  const bounded = !!(spec.rentalCategory || spec.allowRentalLeads) && (spec.priceMin != null || spec.priceMax != null)
  const budget = spec.priceMin != null || spec.priceMax != null
    ? `\nДействующий бюджет: ${spec.priceMin != null ? `от ${spec.priceMin} ` : ''}${spec.priceMax != null ? `до ${spec.priceMax} ` : ''}${spec.budgetCurrency || 'KGS'}. Не пересчитывай валюту.` : ''
  const batches = planBatches('typesafe/jev-1.13', spec.userWant + budget, candidates, !!(spec.rentalCategory || spec.allowRentalLeads), bounded)
  progress?.(`Проверяю полные объявления: ${candidates.length} шт.…`)
  const controller = new AbortController()
  const cancel = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const results: ValidatedResponse[] = new Array(batches.length)
  let next = 0, checked = 0, lastProgress = 0
  async function worker() {
    for (;;) {
      const index = next++
      const batch = batches[index]
      if (!batch) return
      const start = Date.now()
      const response = await postJev(batch.body, { signal: cancel })
      results[index] = validateResponse(response, batch.questions)
      console.info(JSON.stringify({ event:'jev.batch', count:batch.size, latencyMs:Date.now()-start, costUsd:results[index].cost }))
      checked += batch.size
      const now = Date.now()
      if (progress && batches.length > 1 && (checked === candidates.length || now - lastProgress > 2500)) {
        lastProgress = now
        try { progress(`Проверяю объявления: ${checked} из ${candidates.length}…`) } catch { /* Progress is non-critical. */ }
      }
    }
  }
  const workers = Array.from({ length: Math.min(3, batches.length) }, worker)
  try { await Promise.all(workers) }
  catch (error) {
    controller.abort()
    // Let in-flight requests record their usage before the turn's ledger closes.
    await Promise.allSettled(workers)
    throw error
  }
  const answers: Record<string, Answer> = {}
  for (const result of results) Object.assign(answers, result.answers)
  const cards = annotate(candidates, answers, spec, bounded)
  const uncertainCount = cards.filter(card => card.decision.fit === 'possible').length
  const costs = results.flatMap(result => result.cost == null ? [] : [result.cost])
  return { cards, selection: {
    inputCount: candidates.length, acceptedCount: cards.length - uncertainCount, uncertainCount,
    rejectedCount: candidates.length - cards.length, durationMs: Date.now() - started,
    ...(costs.length ? { costUsd: costs.reduce((a, b) => a + b, 0) } : {}),
  } }
}
