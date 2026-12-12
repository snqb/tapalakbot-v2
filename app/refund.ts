import { Database } from 'bun:sqlite'
import { Commerce } from './commerce'
import { telegram } from './telegram'
import { runtime } from './runtime'

const [user, charge, flag] = process.argv.slice(2)
const { session:path, token, proxy, environment } = runtime(process.env)
if (!path || !Number.isSafeInteger(Number(user)) || !charge || (flag && flag !== '--confirm')) {
  throw new Error('Usage: SESSION_DB_PATH=… bun app/refund.ts <user-id> <charge-id> [--confirm]')
}
const db = new Database(path, { create: false, readwrite: true, strict: true })
try {
  const commerce = new Commerce(db, undefined)
  const details = commerce.refundDetails(Number(user), charge)
  if (!details) throw new Error('No matching outstanding payment')
  if (!flag) console.info('Eligible for refund:', details.amount, 'XTR. No money moved.')
  else {
    if (!token) throw new Error('Missing bot token')
    const bot = telegram(token, proxy, environment)
    const confirmed = await commerce.operatorRefund(Number(user), charge,
      (id, key) => bot.api.refundStarPayment(id, key)).catch(() => false)
    if (!confirmed) throw new Error('Refund outcome uncertain. Reconcile with Telegram before retrying.')
    console.info('Refunded', details.amount, 'XTR')
  }
} finally { db.close() }
