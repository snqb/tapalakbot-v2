import { Database } from 'bun:sqlite'
import type { PreCheckoutQuery, SuccessfulPayment, RefundedPayment } from 'grammy/types'
import { ORDER_TTL, token, validUser } from './schema'

type Order = {
  payload: string; user_id: number; amount: number; expires: number
  checkout_id: string | null; charge_id: string | null; provider_charge_id: string | null
  paid_at: number | null; refunded_at: number | null
}

export class Payments {
  constructor(private db: Database, private price: number | undefined) {
    if (price !== undefined && (!Number.isSafeInteger(price) || price <= 0)) throw new Error('Invalid Stars price')
  }

  private order(payload: string) {
    return this.db.query<Order, [string]>('SELECT * FROM commerce_orders WHERE payload = ?').get(payload)
  }

  invoice(userId: number, consent: boolean) {
    if (!validUser(userId) || !consent || this.price === undefined) throw new Error('Sales unavailable or terms not accepted')
    const now = Date.now()
    const payload = token()
    this.db.query('INSERT INTO commerce_orders(payload, user_id, amount, created, expires) VALUES (?, ?, ?, ?, ?)').run(payload, userId, this.price, now, now + ORDER_TTL)
    return { payload, amount: this.price }
  }

  checkout(query: PreCheckoutQuery) {
    if (this.price === undefined || query.total_amount !== this.price) return false
    return this.db.transaction(() => {
      const order = this.order(query.invoice_payload)
      if (!order || order.user_id !== query.from.id || query.currency !== 'XTR' || query.total_amount !== order.amount || order.expires <= Date.now() || order.charge_id || order.refunded_at || !query.id) return false
      if (order.checkout_id && order.checkout_id !== query.id) return false
      this.db.query('UPDATE commerce_orders SET checkout_id = ? WHERE payload = ?').run(query.id, order.payload)
      return true
    }).immediate()
  }

  paid(userId: number, payment: SuccessfulPayment) {
    return this.db.transaction(() => {
      const order = this.order(payment.invoice_payload)
      if (!order || order.user_id !== userId || payment.currency !== 'XTR' || payment.total_amount !== order.amount || !order.checkout_id || order.charge_id || order.refunded_at || !payment.telegram_payment_charge_id || payment.is_recurring || payment.is_first_recurring || payment.subscription_expiration_date !== undefined) return false
      const duplicate = this.db.query('SELECT 1 FROM commerce_orders WHERE charge_id = ?').get(payment.telegram_payment_charge_id)
      if (duplicate) return false
      // An approved pre-checkout can settle after invoice expiry; the buyer has already paid.
      this.db.query('UPDATE commerce_orders SET charge_id = ?, provider_charge_id = ?, paid_at = ? WHERE payload = ?').run(payment.telegram_payment_charge_id, payment.provider_payment_charge_id, Date.now(), order.payload)
      return true
    }).immediate()
  }

  refunded(userId: number, payment: RefundedPayment) {
    return this.db.transaction(() => {
      const order = this.order(payment.invoice_payload)
      if (!order || order.user_id !== userId || payment.currency !== 'XTR' || payment.total_amount !== order.amount || !payment.telegram_payment_charge_id || !order.checkout_id || order.refunded_at) return false
      if (order.charge_id && order.charge_id !== payment.telegram_payment_charge_id) return false
      if (order.provider_charge_id && payment.provider_payment_charge_id && order.provider_charge_id !== payment.provider_payment_charge_id) return false
      if (this.db.query('SELECT 1 FROM commerce_orders WHERE charge_id = ? AND payload != ?').get(payment.telegram_payment_charge_id, order.payload)) return false
      this.db.query('UPDATE commerce_orders SET charge_id = ?, refunded_at = ? WHERE payload = ?').run(payment.telegram_payment_charge_id, Date.now(), order.payload)
      return true
    }).immediate()
  }

  // Inspect a verified settled charge before an operator calls Telegram's refund API.
  refundDetails(userId: number, chargeId: string) {
    const order = this.db.query<Order, [number, string]>('SELECT * FROM commerce_orders WHERE user_id = ? AND charge_id = ? AND paid_at IS NOT NULL AND refunded_at IS NULL').get(userId, chargeId)
    return order ? { userId, chargeId: order.charge_id!, amount: order.amount } : null
  }

  async operatorRefund(userId: number, chargeId: string, refund: (userId: number, chargeId: string) => Promise<boolean>) {
    const details = this.refundDetails(userId, chargeId)
    if (!details) return false
    const order = this.db.query<Order, [number, string]>('SELECT * FROM commerce_orders WHERE user_id = ? AND charge_id = ?').get(userId, chargeId)!
    if (!await refund(userId, chargeId)) return false
    return this.refunded(userId, {
      currency: 'XTR', total_amount: order.amount, invoice_payload: order.payload,
      telegram_payment_charge_id: chargeId,
      ...(order.provider_charge_id ? { provider_payment_charge_id: order.provider_charge_id } : {}),
    })
  }
}
