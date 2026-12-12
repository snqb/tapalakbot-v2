import { Database } from 'bun:sqlite'
import type { Owner, Spec, Track } from '../domain'

export interface Row {
  id: number; user_id: string; chat_id: string | null; thread_id: number | null
  title: string; queries: string; price_min: number | null; price_max: number | null
  budget_currency: string | null; city_id: number | null; rental_category: string | null
  excluded_ids: string | null; enabled: number; notify_interval: number
  last_checked_at: string | null; monitor_minutes: number | null; monitor_revision: number
  monitor_spec: string | null; monitor_legacy: number
  monitor_direct_only: number | null; monitor_due: number
}

export function strings(value: string | null): string[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string' || Number.isSafeInteger(v)).map(String) : []
  } catch {
    // Legacy pr-str vectors can mix numeric IDs and quoted strings without commas.
    if (!/^\s*\[/.test(value)) return [value]
    return [...value.matchAll(/"(?:\\.|[^"\\])*"|\d+/g)].flatMap(m => {
      try { return [String(JSON.parse(m[0]))] } catch { return [] }
    })
  }
}

export function migrate(db: Database) {
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS user_tracks (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, title TEXT NOT NULL, queries TEXT NOT NULL, price_min INTEGER, price_max INTEGER, budget_currency TEXT DEFAULT 'KGS', city_id INTEGER, enabled INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), last_checked_at TEXT, notify_count INTEGER DEFAULT 0, notify_interval INTEGER DEFAULT 24, chat_id TEXT, thread_id INTEGER, excluded_ids TEXT DEFAULT '[]', category_id INTEGER, rental_category TEXT)`)
    const columns = new Set(db.query<{ name: string }, []>('PRAGMA table_info(user_tracks)').all().map(c => c.name))
    for (const [name, type] of Object.entries({ notify_interval: 'INTEGER DEFAULT 24', budget_currency: "TEXT DEFAULT 'KGS'", category_id: 'INTEGER', rental_category: 'TEXT', chat_id: 'TEXT', thread_id: 'INTEGER', excluded_ids: "TEXT DEFAULT '[]'", monitor_minutes: 'INTEGER', monitor_revision: 'INTEGER NOT NULL DEFAULT 0', monitor_spec: 'TEXT', monitor_legacy: 'INTEGER NOT NULL DEFAULT 1', monitor_direct_only: 'INTEGER', monitor_due: 'INTEGER NOT NULL DEFAULT 0' })) {
      if (!columns.has(name)) db.run(`ALTER TABLE user_tracks ADD COLUMN ${name} ${type}`)
    }
    db.run(`CREATE TABLE IF NOT EXISTS track_seen_items (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER NOT NULL, item_id TEXT NOT NULL, rejected INTEGER NOT NULL DEFAULT 0, notified_at TEXT DEFAULT (datetime('now')), UNIQUE(track_id,item_id))`)
    const seen = db.query<{ name: string }, []>('PRAGMA table_info(track_seen_items)').all()
    if (!seen.some(c => c.name === 'rejected')) {
      db.run('ALTER TABLE track_seen_items ADD COLUMN rejected INTEGER NOT NULL DEFAULT 0')
      db.run('UPDATE track_seen_items SET rejected = -1')
    }
    db.run('CREATE INDEX IF NOT EXISTS idx_tracks_user ON user_tracks(user_id)')
    db.run('CREATE INDEX IF NOT EXISTS idx_seen_track ON track_seen_items(track_id)')
    db.run(`CREATE TABLE IF NOT EXISTS monitor_categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, queries TEXT NOT NULL, city_id INTEGER DEFAULT 103184, enabled INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')))`)
    db.run(`CREATE TABLE IF NOT EXISTS monitor_items (id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL, title TEXT, url TEXT, current_price REAL, currency TEXT, image_url TEXT, city TEXT, first_seen TEXT DEFAULT (datetime('now')), last_seen TEXT DEFAULT (datetime('now')))`)
    db.run(`CREATE TABLE IF NOT EXISTS monitor_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, price REAL NOT NULL, currency TEXT, scanned_at TEXT DEFAULT (datetime('now')))`)
    const snapshots = db.query<{ name: string }, []>('PRAGMA table_info(monitor_snapshots)').all()
    if (!snapshots.some(c => c.name === 'currency')) db.run('ALTER TABLE monitor_snapshots ADD COLUMN currency TEXT')
    db.run('CREATE INDEX IF NOT EXISTS idx_snapshots_item ON monitor_snapshots(item_id)')
  })()
}

export function spec(row: Row): Spec {
  let extra: Partial<Spec> = {}
  if (row.monitor_spec) { try { extra = JSON.parse(row.monitor_spec) as Partial<Spec> } catch { /* legacy fields remain usable */ } }
  return { ...extra, userWant: row.title, queries: strings(row.queries), priceMin: row.price_min, priceMax: row.price_max, budgetCurrency: row.budget_currency ?? undefined, cityId: row.city_id, rentalCategory: row.rental_category, excludedIds: strings(row.excluded_ids) }
}
export function checkedAt(row: Row): number | undefined {
  if (!row.last_checked_at) return undefined
  const value = Date.parse(row.last_checked_at.replace(' ', 'T') + (/[zZ]|[+-]\d\d:\d\d$/.test(row.last_checked_at) ? '' : 'Z'))
  return Number.isFinite(value) ? value : undefined
}
export function track(row: Row): Track {
  const lastCheckedAt = checkedAt(row)
  return { ...spec(row), id: row.id, enabled: row.enabled === 1, minutes: row.monitor_minutes ?? row.notify_interval * 60, revision: row.monitor_revision,
    ...(row.monitor_direct_only == null ? {} : { directOnly: row.monitor_direct_only === 1 }),
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }) }
}
export function ownerValid(o: Owner): boolean {
  if (!Number.isSafeInteger(o.userId) || o.userId <= 0 || !Number.isSafeInteger(o.chatId) || o.chatId === 0 || (o.threadId !== undefined && (!Number.isSafeInteger(o.threadId) || o.threadId <= 0))) return false
  const key = o.threadId ? `${o.userId}:${o.chatId}:${o.threadId}` : o.userId === o.chatId ? `${o.userId}` : `${o.userId}:${o.chatId}`
  return o.id === `tg-${key}`
}
export function owns(row: Row, o: Owner): boolean {
  return row.user_id === o.id && ((row.chat_id === String(o.chatId) && row.thread_id === (o.threadId ?? null)) || (row.chat_id === null && row.thread_id === null && o.chatId === o.userId && !o.threadId))
}
export function rowOwner(row: Row): Owner | undefined {
  const m = /^tg-(\d+)(?::(-?\d+))?(?::(\d+))?$/.exec(row.user_id)
  if (!m) return
  const userId = Number(m[1]), chatId = row.chat_id === null ? userId : Number(row.chat_id), threadId = row.thread_id ?? undefined
  const result = { id: row.user_id, userId, chatId, threadId }
  return ownerValid(result) ? result : undefined
}
