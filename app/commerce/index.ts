import { Database } from 'bun:sqlite'
import type { PreCheckoutQuery, SuccessfulPayment, RefundedPayment } from 'grammy/types'
import { initialize } from './schema'
import { Payments } from './payments'
import { Quota } from './quota'

export class Commerce extends Quota {
  private payments: Payments
  constructor(private database: Database, price: number | undefined) {
    initialize(database)
    super(database)
    this.payments = new Payments(database, price)
  }

  invoice(userId: number, consent: boolean) { return this.payments.invoice(userId, consent) }
  checkout(query: PreCheckoutQuery) { return this.payments.checkout(query) }
  paid(userId: number, payment: SuccessfulPayment) { return this.payments.paid(userId, payment) }
  refunded(userId: number, payment: RefundedPayment) { return this.payments.refunded(userId, payment) }
  refundDetails(userId: number, chargeId: string) { return this.payments.refundDetails(userId, chargeId) }
  operatorRefund(userId: number, chargeId: string, refund: (userId: number, chargeId: string) => Promise<boolean>) {
    return this.payments.operatorRefund(userId, chargeId, refund)
  }

  stats() {
    const users = this.database.query<{ n: number }, []>('SELECT count(*) AS n FROM commerce_users').get()!.n
    const referrals = this.database.query<{ n: number }, []>('SELECT count(*) AS n FROM commerce_users WHERE referral_rewarded = 1').get()!.n
    const searches = this.database.query<{ n: number }, []>("SELECT count(*) AS n FROM commerce_reservations WHERE state = 'committed'").get()!.n
    const orders = this.database.query<{ paid: number; refunded: number }, []>('SELECT count(paid_at) AS paid, count(refunded_at) AS refunded FROM commerce_orders').get()!
    return { users, referrals, searches, paid: orders.paid, refunded: orders.refunded }
  }
}
