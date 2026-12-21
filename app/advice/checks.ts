// A missing verdict invalidates the whole operation. An individual photo
// failure is instead a typed inspection result, so other photos can proceed.
export async function checkInOrder<T, R>(
  items: T[], signal: AbortSignal | undefined,
  check: (item: T, stop: AbortSignal) => Promise<R | null>,
): Promise<R[] | null> {
  const controller = new AbortController()
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const results: R[] = []
  let next = 0
  async function worker() {
    while (!stop.aborted && next < items.length) {
      const index = next++
      const result = await check(items[index]!, stop)
      if (result === null) {
        controller.abort()
        return
      }
      results[index] = result
    }
  }
  const workers = Array.from({ length: Math.min(3, items.length) }, worker)
  try {
    await Promise.all(workers)
  } catch (error) {
    controller.abort()
    await Promise.allSettled(workers)
    throw error
  }
  signal?.throwIfAborted()
  return stop.aborted ? null : results
}
