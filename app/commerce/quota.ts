import { Database } from 'bun:sqlite'
import { localDay, PASS, REFERRAL_CAP, token, validUser } from './schema'

type User = { user_id: number; code: string; inviter: number | null; bonus: number; referral_rewarded: number }
type Grant = { paid_at: number }
export function extendPass(until:number, paidAt:number) {
  return Math.max(until,paidAt) + PASS
}


export class Quota {
  constructor(private db: Database) {}
  private rewarded(userId:number) {
    return this.db.query<{ n:number }, [number]>(
      'SELECT count(*) AS n FROM commerce_users WHERE inviter = ? AND referral_rewarded = 1'
    ).get(userId)!.n
  }


  visit(userId: number, payload?: string) {
    if (!validUser(userId)) throw new Error('Invalid user ID')
    return this.db.transaction(() => {
      if (this.user(userId)) return false
      const match = /^ref_([0-9a-f]{32})$/.exec(payload ?? '')
      const inviter = match ? this.db.query<{ user_id: number }, [string]>('SELECT user_id FROM commerce_users WHERE code = ?').get(match[1]!)?.user_id : undefined
      const eligible = inviter !== undefined && inviter !== userId && this.rewarded(inviter) < REFERRAL_CAP
      this.db.query('INSERT INTO commerce_users(user_id, code, inviter) VALUES (?, ?, ?)').run(userId, token(), eligible ? inviter : null)
      return eligible
    }).immediate()
  }

  private user(userId: number) {
    return this.db.query<User, [number]>('SELECT * FROM commerce_users WHERE user_id = ?').get(userId)
  }

  private entitlement(userId: number) {
    const grants = this.db.query<Grant, [number]>('SELECT paid_at FROM commerce_orders WHERE user_id = ? AND paid_at IS NOT NULL AND refunded_at IS NULL ORDER BY paid_at, rowid').all(userId)
    let end = 0
    for (const grant of grants) end = extendPass(end,grant.paid_at)
    return end
  }

  private balance(user: User, now: number) {
    const day = localDay(now)
    const base = this.db.query<{ n: number }, [number, number]>("SELECT count(*) AS n FROM commerce_reservations WHERE user_id = ? AND day = ? AND pool = 'base' AND state IN ('pending', 'committed')").get(user.user_id, day)!.n
    const held = this.db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM commerce_reservations WHERE user_id = ? AND pool = 'bonus' AND state = 'pending'").get(user.user_id)!.n
    const until = this.entitlement(user.user_id)
    return { until, pro: until > now, base: Math.max(0, (until > now ? 30 : 3) - base), bonus: Math.max(0, user.bonus - held) }
  }

  account(userId: number) {
    this.visit(userId)
    return this.db.transaction(() => {
      const user = this.user(userId)!
      const { until, pro, base, bonus } = this.balance(user, Date.now())
      return { until, pro, remaining:base + bonus, bonus, code:user.code, invites:this.rewarded(userId) }
    }).immediate()
  }

  reserve(userId: number): Reservation | null {
    this.visit(userId)
    const id = token()
    const reserved = this.db.transaction(() => {
      const now = Date.now()
      const balance = this.balance(this.user(userId)!, now)
      const pool = balance.base > 0 ? 'base' : balance.bonus > 0 ? 'bonus' : null
      if (!pool) return false
      this.db.query("INSERT INTO commerce_reservations VALUES (?, ?, ?, ?, 'pending')").run(id, userId, localDay(now), pool)
      return true
    }).immediate()
    if (!reserved) return null
    return {
      commit: (nonempty = false) => this.finish(id, userId, true, nonempty),
      release: () => this.finish(id, userId, false, false),
    }
  }

  private finish(id: string, userId: number, commit: boolean, nonempty: boolean) {
    this.db.transaction(() => {
      const row = this.db.query<{ pool: string }, [string, number]>("SELECT pool FROM commerce_reservations WHERE id = ? AND user_id = ? AND state = 'pending'").get(id, userId)
      if (!row) return
      this.db.query('UPDATE commerce_reservations SET state = ? WHERE id = ?').run(commit ? 'committed' : 'released', id)
      if (!commit) return
      if (row.pool === 'bonus') this.db.query('UPDATE commerce_users SET bonus = bonus - 1 WHERE user_id = ?').run(userId)
      const user = this.user(userId)!
      if (!nonempty || user.inviter === null || user.referral_rewarded) return
      if (this.rewarded(user.inviter) >= REFERRAL_CAP) return
      this.db.query('UPDATE commerce_users SET referral_rewarded = 1, bonus = bonus + 3 WHERE user_id = ?').run(userId)
      this.db.query('UPDATE commerce_users SET bonus = bonus + 3 WHERE user_id = ?').run(user.inviter)
    }).immediate()
  }

  // Call only on exclusive startup, after all workers of the previous process have stopped.
  recoverReservations() {
    return this.db.query("UPDATE commerce_reservations SET state = 'released' WHERE state = 'pending'").run().changes
  }
}

export interface Reservation {
  commit(nonempty?: boolean): void
  release(): void
}
