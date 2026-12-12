import { AsyncLocalStorage } from 'node:async_hooks'
import type { Database } from 'bun:sqlite'
import { localDay } from './schema'

type Service = 'jev' | 'agent' | 'vision' | 'exa'
type Channel = 'dialog' | 'monitor'
type Usage = { day:number; service:Service; calls:number; priced:number; usd:number }
const active = new AsyncLocalStorage<Map<string,Usage>>()

// Only extract the provider's cumulative amount. Never store raw model output,
// queries, account identifiers or the contents of a marketplace response.
export function reportedCost(response:unknown):number | undefined {
  const usage = (response as {usage?:{cost?:unknown; cost_usd?:unknown}} | null)?.usage
  const value = usage?.cost ?? usage?.cost_usd
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function recordCall(service:Service, cost:unknown) {
  const pending = active.getStore()
  if (!pending) return
  const day = localDay(Date.now()), key = `${day}:${service}`
  let row = pending.get(key)
  if (!row) {
    row = {day,service,calls:0,priced:0,usd:0}
    pending.set(key,row)
  }
  row.calls++
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
    row.priced++
    row.usd += cost
  }
}

// Amortize the write across all the concurrent JEV batches in one turn or watch.
// A failure in accounting must not trigger a retry of a paid API call or delivery.
export async function withUsage<T>(db:Database, channel:Channel, run:()=>Promise<T>) {
  const pending = new Map<string,Usage>()
  try { return await active.run(pending,run) }
  finally {
    if (pending.size) {
      try {
        const append = db.query(`INSERT INTO commerce_usage (day,channel,service,calls,priced,usd)
          VALUES (?,?,?,?,?,?) ON CONFLICT(day,channel,service) DO UPDATE SET
          calls=calls+excluded.calls, priced=priced+excluded.priced, usd=usd+excluded.usd`)
        db.transaction(() => {
          for (const row of pending.values()) append.run(row.day,channel,row.service,row.calls,row.priced,row.usd)
        })()
      } catch { console.warn('commerce.usage_not_saved') }
    }
  }
}
