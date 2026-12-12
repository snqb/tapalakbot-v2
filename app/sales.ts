import { Database } from 'bun:sqlite'
import { DAY, localDay } from './commerce/schema'
import { extendPass } from './commerce/quota'
import { runtime } from './runtime'

type Spending = { channel:string; service:string; calls:number; priced:number; usd:number }
type Orders = {
  created:number; paid:number; refunded:number; grossXtr:number; refundedXtr:number
  unmatchedRefunds:number; unmatchedRefundXtr:number
}

function currentAccess(db:Database) {
  const now = Date.now()
  const grants = db.query<{user_id:number; paid_at:number},[]>(`
    SELECT user_id,paid_at FROM commerce_orders
    WHERE paid_at IS NOT NULL AND refunded_at IS NULL ORDER BY user_id,paid_at,rowid`)
  let last:number | undefined, until = 0, activePro = 0
  for (const grant of grants.iterate()) {
    if (grant.user_id !== last) {
      last = grant.user_id
      until = 0
    }
    const end = extendPass(until,grant.paid_at)
    if (until <= now && end > now) activePro++
    until = end
  }
  const users = db.query<{rewardedInvites:number; unusedBonus:number},[]>(`
    SELECT COUNT(*) FILTER (WHERE referral_rewarded=1) rewardedInvites,
      COALESCE(SUM(bonus),0) unusedBonus FROM commerce_users`).get()!
  const unpaid = db.query<{awaitingCheckout:number; awaitingSettlement:number},[number]>(`
    SELECT COUNT(*) FILTER (WHERE checkout_id IS NULL AND expires>?) awaitingCheckout,
      COUNT(checkout_id) awaitingSettlement FROM commerce_orders
    WHERE paid_at IS NULL AND refunded_at IS NULL`).get(now)!
  return {activePro,...users,...unpaid}
}

// Use separate event dates: a refund today need not belong to today's purchases.
export function sales(db:Database, day = localDay(Date.now())) {
  const from = day * DAY - 6 * 3_600_000, to = from + DAY
  return db.transaction(() => {
    const orders = db.query<Orders,[number,number]>(`
      SELECT COUNT(*) FILTER (WHERE created>=?1 AND created<?2) created,
        COUNT(*) FILTER (WHERE paid_at>=?1 AND paid_at<?2) paid,
        COUNT(*) FILTER (WHERE refunded_at>=?1 AND refunded_at<?2 AND paid_at IS NOT NULL) refunded,
        COUNT(*) FILTER (WHERE refunded_at>=?1 AND refunded_at<?2 AND paid_at IS NULL) unmatchedRefunds,
        COALESCE(SUM(amount) FILTER (WHERE refunded_at>=?1 AND refunded_at<?2 AND paid_at IS NULL),0) unmatchedRefundXtr,
        COALESCE(SUM(amount) FILTER (WHERE paid_at>=?1 AND paid_at<?2),0) grossXtr,
        COALESCE(SUM(amount) FILTER (WHERE refunded_at>=?1 AND refunded_at<?2 AND paid_at IS NOT NULL),0) refundedXtr
      FROM commerce_orders`).get(from,to)!
    const searches = db.query<{ completed:number; searchers:number; bonus:number },[number]>(`
      SELECT COUNT(*) completed, COUNT(DISTINCT user_id) searchers,
        COUNT(*) FILTER (WHERE pool='bonus') bonus
      FROM commerce_reservations WHERE day=? AND state='committed'`).get(day)!
    const providers = db.query<Spending,[number]>(`SELECT channel,service,calls,priced,usd
      FROM commerce_usage WHERE day=? ORDER BY channel,service`).all(day)
    const missingPrices = providers.reduce((n,row) => n + row.calls - row.priced,0)
    const reportedUsd = providers.some(row => row.priced)
      ? providers.reduce((sum,row) => sum+row.usd,0) : null
    return {
      bishkekDate:new Date(day*DAY).toISOString().slice(0,10), searches,
      currentSnapshot:currentAccess(db),
      orders:{ ...orders, beforeFeesXtr:orders.grossXtr-orders.refundedXtr },
      providers:providers.map(row => ({...row,usd:row.priced ? row.usd : null})), reportedUsd, missingPrices,
    }
  })()
}

if (import.meta.main) {
  const profile = runtime(process.env)
  const date = process.argv[2]
  const day = date === undefined ? localDay(Date.now()) : Date.parse(date+'T00:00:00Z') / DAY
  if (process.argv.length > 3 || !Number.isInteger(day) || (date && new Date(day*DAY).toISOString().slice(0,10) !== date)) {
    throw new Error('Usage: bun run sales [YYYY-MM-DD]')
  }
  if (!profile.session) throw new Error('Select the session database with SESSION_DB_PATH')
  const db = new Database(profile.session, { readonly:true, strict:true })
  try {
    console.log(JSON.stringify({environment:profile.environment,...sales(db,day)},null,2))
  } finally { db.close() }
}
