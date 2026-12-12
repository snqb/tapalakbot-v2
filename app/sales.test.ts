import { expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Commerce } from './commerce'
import { localDay } from './commerce/schema'
import { recordCall, reportedCost, withUsage } from './commerce/usage'
import { sales } from './sales'

test('refund date differs from purchase date, Bishkek day boundary and no double-counted sales', () => {
  const db = new Database(':memory:',{strict:true})
  const midnight = Date.parse('2026-12-11T18:00:00Z')
  const clock = spyOn(Date,'now').mockReturnValue(midnight-1)
  try {
    const c = new Commerce(db,85)
    c.reserve(1)!.commit(true)
    c.reserve(1)!.release()
    const bill = c.invoice(1,true)
    const details = {invoice_payload:bill.payload,currency:'XTR' as const,total_amount:85}
    expect(c.checkout({...details,id:'choice',from:{id:1,is_bot:false,first_name:'Local'}})).toBe(true)
    const receipt = {...details,telegram_payment_charge_id:'private-charge',provider_payment_charge_id:''}
    expect(c.paid(1,receipt)).toBe(true)
    clock.mockReturnValue(midnight)
    expect(c.refunded(1,receipt)).toBe(true)
    expect(c.refunded(1,receipt)).toBe(false)
    const previous = sales(db,localDay(midnight)-1)
    expect(previous.bishkekDate).toBe('2026-12-11')
    expect(previous.searches).toMatchObject({completed:1,searchers:1})
    expect(previous.orders).toMatchObject({paid:1,created:1,grossXtr:85,refundedXtr:0,beforeFeesXtr:85})
    expect(sales(db).orders).toMatchObject({paid:0,created:0,refunded:1,refundedXtr:85,beforeFeesXtr:-85})
    expect(JSON.stringify(previous)).not.toContain(receipt.telegram_payment_charge_id)
  } finally { clock.mockRestore(); db.close() }
})

test('stacked passes count one subscriber and a refund without settlement is not a second debit', () => {
  const db = new Database(':memory:',{strict:true})
  const now = Date.parse('2026-10-20T12:00:00Z')
  const clock = spyOn(Date,'now').mockReturnValue(now)
  try {
    const c = new Commerce(db,85)
    const order = (id:string) => {
      const {payload} = c.invoice(8,true)
      const bill = {invoice_payload:payload,currency:'XTR' as const,total_amount:85}
      expect(c.checkout({...bill,id,from:{id:8,is_bot:false,first_name:'B'}})).toBe(true)
      return {...bill,telegram_payment_charge_id:id,provider_payment_charge_id:''}
    }
    const first = order('first')
    expect(c.paid(8,first)).toBe(true)
    expect(c.paid(8,first)).toBe(false)
    expect(c.paid(8,order('second'))).toBe(true)
    clock.mockReturnValue(Date.parse('2026-12-02T12:00:00Z'))
    expect(c.account(8).pro).toBe(true)
    const reversed = order('reversed')
    expect(c.refunded(8,reversed)).toBe(true)
    expect(c.paid(8,reversed)).toBe(false)
    order('approved')
    c.invoice(8,true)
    c.visit(9,`ref_${c.account(8).code}`)
    c.reserve(9)!.commit(true)
    const summary = sales(db)
    expect(summary.orders).toMatchObject({paid:0,unmatchedRefunds:1,unmatchedRefundXtr:85,beforeFeesXtr:0})
    expect(summary.currentSnapshot).toEqual({
      activePro:1,awaitingCheckout:1,awaitingSettlement:1,rewardedInvites:1,unusedBonus:6,
    })
    expect(c.refunded(8,first)).toBe(true)
    expect(sales(db).currentSnapshot.activePro).toBe(0)
  } finally { clock.mockRestore(); db.close() }
})

test('simultaneous dialog and alert costs stay separate and missing prices never mean free', async () => {
  const db = new Database(':memory:',{strict:true})
  try {
    new Commerce(db,undefined)
    const gate = Promise.withResolvers<void>()
    const dialog = withUsage(db,'dialog',async () => {
      recordCall('agent',reportedCost({usage:{cost:-1}}))
      await gate.promise
      recordCall('jev',reportedCost({usage:{cost_usd:0.02}}))
      recordCall('jev',undefined)
      throw new Error('delivery failed')
    })
    await withUsage(db,'monitor',async () => {
      recordCall('jev',reportedCost({usage:{cost:0.005}}))
      recordCall('jev',0)
    })
    gate.resolve()
    await expect(dialog).rejects.toThrow('delivery failed')
    const result = sales(db)
    expect(result.providers).toEqual([
      {channel:'dialog',service:'agent',calls:1,priced:0,usd:null},
      {channel:'dialog',service:'jev',calls:2,priced:1,usd:0.02},
      {channel:'monitor',service:'jev',calls:2,priced:2,usd:0.005},
    ])
    expect(result.missingPrices).toBe(2)
    expect(result.reportedUsd).toBeCloseTo(0.025,8)
    expect(sales(db,localDay(Date.now())-1).reportedUsd).toBeNull()
  } finally { db.close() }
})
