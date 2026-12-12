import { Database } from 'bun:sqlite'

export const DAY = 86_400_000
export const PASS = 30 * DAY
export const ORDER_TTL = DAY
export const REFERRAL_CAP = 10

export function initialize(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS commerce_users (
      user_id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
      inviter INTEGER, bonus INTEGER NOT NULL DEFAULT 0,
      referral_rewarded INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS commerce_reservations (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, day INTEGER NOT NULL,
      pool TEXT NOT NULL, state TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS commerce_reservations_user_day
      ON commerce_reservations(user_id, day, state);
    CREATE TABLE IF NOT EXISTS commerce_orders (
      payload TEXT PRIMARY KEY, user_id INTEGER NOT NULL, amount INTEGER NOT NULL,
      created INTEGER NOT NULL, expires INTEGER NOT NULL, checkout_id TEXT,
      charge_id TEXT UNIQUE, provider_charge_id TEXT, paid_at INTEGER, refunded_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS commerce_orders_user ON commerce_orders(user_id, paid_at);
    CREATE TABLE IF NOT EXISTS commerce_usage (
      day INTEGER NOT NULL, channel TEXT NOT NULL, service TEXT NOT NULL,
      calls INTEGER NOT NULL, priced INTEGER NOT NULL, usd REAL NOT NULL,
      PRIMARY KEY(day,channel,service)
    );
  `)
}

export function localDay(now: number) { return Math.floor((now + 6 * 3_600_000) / DAY) }
export function token() { return crypto.randomUUID().replaceAll('-', '') }
export function validUser(id: number) { return Number.isSafeInteger(id) && id > 0 }
