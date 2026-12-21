import type { Progress } from '../domain'
import type { Batch } from './batch'
import { postJev } from './transport'
import { validateResponse, type Answer, type ValidatedResponse } from './validation'

const parallelism = 3

// The text and photo passes use independent question indices, but share the
// same per-search allowance. Hand a freed slot to the oldest waiting worker.
export class BatchSlots {
  readonly controller = new AbortController()
  private free = parallelism
  private readonly waiting: Array<() => void> = []

  acquire() {
    if (this.free) {
      this.free--
      return
    }
    return new Promise<void>(resolve => this.waiting.push(resolve))
  }

  release() {
    const next = this.waiting.shift()
    if (next) next()
    else this.free++
  }
}

// A screen can grow while the collector is still fetching pages. Workers
// drain only sealed batches; results and costs always fold in input order.
type OnValidated = (first: number, end: number, answers: ValidatedResponse['answers']) => void

export function batchRun(
  stage: 'screen' | 'detail', progress?: Progress, signal?: AbortSignal, slots?: BatchSlots,
  onValidated?: OnValidated,
) {
  const controller = slots?.controller ?? new AbortController()
  const cancel = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let batches: Batch[] = []
  const results: ValidatedResponse[] = []
  const workers: Promise<void>[] = []
  let active = 0, queued = 0, count = 0
  const label = stage === 'screen' ? 'Сравниваю с запросом' : 'Проверяю объявления'
  let next = 0, offset = 0, checked = 0, lastProgress = 0
  async function worker() {
    while (!cancel.aborted && next < batches.length) {
      const index = next++
      const batch = batches[index]!
      const first = offset
      offset += batch.size
      if (slots) await slots.acquire()
      try {
        cancel.throwIfAborted()
        const start = Date.now()
        const response = await postJev(batch.body, { signal: cancel })
        results[index] = validateResponse(response, batch.questions)
        if (!cancel.aborted) onValidated?.(first, first + batch.size, results[index].answers)
        console.info(JSON.stringify({ event:'jev.batch', stage, count:batch.size, latencyMs:Date.now()-start, costUsd:results[index].cost }))
      } catch (error) {
        // Cancel both passes before the next waiter can start another request.
        controller.abort(error)
        break
      } finally {
        slots?.release()
      }
      checked += batch.size
      const now = Date.now()
      if (count && progress && batches.length > 1 && (checked === count || now - lastProgress > 2500)) {
        lastProgress = now
        try { progress(`${label}: ${checked} из ${count}…`) } catch { /* Progress is non-critical. */ }
      }
    }
    // Retire synchronously: append can run before a promise finalizer.
    active--
  }
  function append(chunk: Batch[]) {
    cancel.throwIfAborted()
    if (!batches.length) batches = chunk
    else batches.push(...chunk)
    if (!count) for (const batch of chunk) queued += batch.size
    while (!cancel.aborted && active < parallelism && next < batches.length) {
      active++
      workers.push(worker())
    }
  }
  async function finish(chunk: Batch[], total: number) {
    count = total
    append(chunk)
    await Promise.all(workers)
    cancel.throwIfAborted()
    const answers: Record<string, Answer> = {}
    let costUsd: number | undefined
    for (const result of results) {
      if (!onValidated) Object.assign(answers, result.answers)
      if (result.cost != null) costUsd = (costUsd ?? 0) + result.cost
    }
    return { answers, costUsd }
  }
  async function stop(error: unknown) {
    controller.abort(error)
    await Promise.allSettled(workers)
  }
  return { append, finish, stop, signal: cancel, get queued() { return queued } }
}
