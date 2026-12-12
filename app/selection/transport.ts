import { recordCall, reportedCost } from '../commerce/usage'
import { parseUniqueJson } from './json'

export class SelectionUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SelectionUnavailable'
  }
}

export async function postJev(body: unknown, options: { signal?: AbortSignal } = {}): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw new SelectionUnavailable('Jev API key is unavailable')
  const url = process.env.JEV_BASE_URL || 'https://openrouter.ai/api/v1/systemone'
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)])
    : AbortSignal.timeout(30_000)
  let result:unknown
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-Correlation-Id': crypto.randomUUID() },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal,
    })
    if (!response.ok) throw new SelectionUnavailable(`Jev HTTP request failed (${response.status})`)
    result = parseUniqueJson(await response.text())
    return result
  } catch (error) {
    if (error instanceof SelectionUnavailable) throw error
    throw new SelectionUnavailable('Jev request failed or timed out')
  } finally { recordCall('jev',reportedCost(result)) }
}
