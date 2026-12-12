import { afterEach, describe, expect, test, spyOn } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { PreCheckoutQuery, SuccessfulPayment } from 'grammy/types'
import { Commerce } from './index'
import { DAY } from './schema'

const databases: Database[] = []
function setup(price: number | undefined = 100) {
  const db = new Database(':memory:')
  databases.push(db)
  return { db, commerce: new Commerce(db, price) }
}
afterEach(() => { for (const db of databases.splice(0)) db.close() })
function payment(payload: string, charge = 'charge'): SuccessfulPayment {
  return { invoice_payload: payload, currency: 'XTR', total_amount: 100, telegram_payment_charge_id: charge, provider_payment_charge_id: 'provider' }
}
function checkout(payload: string, user = 1, id = 'check'): PreCheckoutQuery {
  return { id, from: { id: user, is_bot: false, first_name: 'A' }, currency: 'XTR', total_amount: 100, invoice_payload: payload }
}

describe('commerce', () => {
  test('reserves atomically, consumes only successful searches and recovers only explicitly', () => {
    const { db, commerce } = setup()
    const first = commerce.reserve(1)!
    const second = commerce.reserve(1)!
    const third = commerce.reserve(1)!
    expect(commerce.reserve(1)).toBeNull()
    first.commit(false)
    second.release()
    const reopened = new Commerce(db, 100)
    expect(reopened.account(1).remaining).toBe(1)
    expect(reopened.recoverReservations()).toBe(1)
    third.commit(true) // recovered handles cannot spend or award
    expect(reopened.account(1).remaining).toBe(2)
  })

  test('Bishkek midnight resets daily quota', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(18 * 3_600_000 - 1)
    try {
      const { commerce } = setup()
      for (let i = 0; i < 3; i++) commerce.reserve(1)!.commit()
      expect(commerce.account(1).remaining).toBe(0)
      clock.mockReturnValue(18 * 3_600_000)
      expect(commerce.account(1).remaining).toBe(3)
    } finally { clock.mockRestore() }
  })

  test('only first nonempty committed invited search grants once, capped and no self-referrals', () => {
    const { commerce } = setup()
    const code = commerce.account(1).code
    commerce.visit(1, `ref_${code}`)
    for (let user = 2; user < 13; user++) {
      commerce.visit(user, `ref_${code}`)
      commerce.visit(user, 'ref_bad')
      commerce.reserve(user)!.commit(false)
      commerce.reserve(user)!.commit(true)
      expect(commerce.account(user).remaining).toBe(user === 12 ? 1 : 4)
    }
    expect(commerce.account(1).invites).toBe(10)
    expect(commerce.account(1).remaining).toBe(33)
  })

  test('validates checkout, payer, amount, replay, settlement and confirmed refund', async () => {
    const { commerce } = setup()
    expect(() => commerce.invoice(1, false)).toThrow()
    const { payload } = commerce.invoice(1, true)
    expect(commerce.checkout(checkout(payload, 2))).toBe(false)
    expect(commerce.checkout({ ...checkout(payload), total_amount: 99 })).toBe(false)
    expect(commerce.checkout(checkout(payload))).toBe(true)
    expect(commerce.paid(2, payment(payload))).toBe(false)
    expect(commerce.paid(1, payment(payload))).toBe(true)
    expect(commerce.paid(1, payment(payload))).toBe(false)
    expect(commerce.account(1).pro).toBe(true)
    expect(await commerce.operatorRefund(2, 'charge', async () => { throw Error('must not call') })).toBe(false)
    expect(await commerce.operatorRefund(1, 'charge', async () => false)).toBe(false)
    expect(commerce.account(1).pro).toBe(true)
    expect(await commerce.operatorRefund(1, 'charge', async () => true)).toBe(true)
    expect(commerce.account(1).pro).toBe(false)
    expect(commerce.refunded(1, payment(payload))).toBe(false)
  })

  test('expired invoices cannot pre-checkout; approved payments can arrive late', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const { commerce } = setup()
      const a = commerce.invoice(1, true).payload
      const b = commerce.invoice(1, true).payload
      expect(commerce.checkout(checkout(a))).toBe(true)
      clock.mockReturnValue(1_000_000 + DAY)
      expect(commerce.checkout(checkout(b))).toBe(false)
      expect(commerce.paid(1, payment(a))).toBe(true)
    } finally { clock.mockRestore() }
  })

  test('disabled sales and duplicate charge cannot produce a second grant', () => {
    const disabled = setup(100)
    const noSales = new Commerce(disabled.db, undefined)
    expect(() => noSales.invoice(1, true)).toThrow()
    const pending = disabled.commerce.invoice(1,true)
    expect(noSales.checkout(checkout(pending.payload))).toBe(false)
    expect(new Commerce(disabled.db,200).checkout(checkout(pending.payload))).toBe(false)
    expect(disabled.commerce.checkout(checkout(pending.payload))).toBe(true)
    expect(noSales.paid(1,payment(pending.payload))).toBe(true)
    const { commerce } = setup()
    const a = commerce.invoice(1, true).payload
    const b = commerce.invoice(1, true).payload
    expect(commerce.checkout(checkout(a))).toBe(true)
    expect(commerce.checkout(checkout(b, 1, 'other'))).toBe(true)
    expect(commerce.paid(1, payment(a))).toBe(true)
    expect(commerce.paid(1, payment(b))).toBe(false)
    expect(commerce.paid(1, payment(b, 'other-charge'))).toBe(true)
    expect(commerce.account(1).until).toBeGreaterThan(Date.now() + 59 * DAY)
  })
})
