import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { migrateAdvice } from './advice'
import type { Match, Session } from './domain'

export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true, strict: true })
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
  return db
}

const legacyId = z.union([z.number(), z.string()]).transform(String)
const legacyRequest = z.looseObject({
  'user-want': z.string(), 'task-id': z.string().nullish(),
  queries: z.array(z.string()).nullish(), 'compare-by': z.array(z.string()).nullish(),
  'price-min': z.number().nullish(), 'price-max': z.number().nullish(),
  'city-id': z.number().nullish(), 'budget-currency': z.string().nullish(),
  'rental-category': z.string().nullish(), 'tracking-id': z.coerce.number().int().positive().nullish(),
  'tracking-enabled': z.boolean().nullish(), feedback: z.array(z.string()).nullish(),
  'excluded-ids': z.array(legacyId).nullish(), 'pool-ids': z.array(legacyId).nullish(),
  'known-ids': z.array(legacyId).nullish(),
})

function migrate(json: string): Session {
  const snapshot = JSON.parse(json)
  const messages = Array.isArray(snapshot) ? snapshot : snapshot.messages ?? []
  const history = z.array(z.object({ role: z.enum(['user','assistant']), content: z.string() })
    .catch(() => ({ role: 'assistant' as const, content: '' }))).parse(messages)
    .filter(m => m.content).slice(-20)
  const raw = snapshot.data?.['buying-request']
  if (!raw) return { history }
  const old = legacyRequest.parse(raw)
  const taskId = old['task-id'] ?? crypto.randomUUID()
  return {
    history, advice: migrateAdvice({ ...old, 'task-id': taskId }),
    request: {
      userWant: old['user-want'], taskId, queries: old.queries ?? [],
      priceMin: old['price-min'], priceMax: old['price-max'], cityId: old['city-id'],
      budgetCurrency: old['budget-currency'] ?? 'KGS', rentalCategory: old['rental-category'],
      trackingId: old['tracking-id'] ?? undefined, trackingEnabled: old['tracking-enabled'] ?? undefined,
      feedback: old.feedback ?? [], excludedIds: old['excluded-ids'] ?? [],
      compareBy: old['compare-by'] ?? [], poolIds: old['pool-ids'] ?? [], knownIds: old['known-ids'] ?? [],
      // An old row number without a confirmed in-memory page cannot authorize a new action.
      shown: [],
    },
  }
}

export class Store {
  constructor(readonly db: Database) {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS conversations (
        owner TEXT PRIMARY KEY, snapshot TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT (unixepoch())
      ); CREATE TABLE IF NOT EXISTS favorites (
        owner TEXT NOT NULL, listing TEXT NOT NULL, card TEXT NOT NULL,
        PRIMARY KEY(owner, listing)
      ); CREATE TABLE IF NOT EXISTS received_updates (
        id INTEGER PRIMARY KEY, received INTEGER NOT NULL DEFAULT (unixepoch())
      ); CREATE TABLE IF NOT EXISTS pending_dialogs (
        owner TEXT PRIMARY KEY, update_id INTEGER NOT NULL, payload TEXT NOT NULL
      )`)
      // Never overwrite a v3 task on restart, nor change the v2 snapshot needed for rollback.
      if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get()) {
        const old = db.query<{ user_id:string; messages_json:string }, []>(`SELECT user_id, messages_json
          FROM sessions WHERE bot_id='tapalakbot' AND NOT EXISTS (
            SELECT 1 FROM conversations WHERE owner=sessions.user_id
          )`)
        for (const row of old.iterate()) this.save(row.user_id, migrate(row.messages_json))
      }
    }).immediate()
  }

  load(id: string): Session {
    const row = this.db.query<{ snapshot:string }, [string]>('SELECT snapshot FROM conversations WHERE owner=?').get(id)
    return row ? JSON.parse(row.snapshot) : { history: [] }
  }

  save(id: string, state: Session) {
    this.db.query(`INSERT INTO conversations(owner,snapshot) VALUES (?,?) ON CONFLICT(owner)
      DO UPDATE SET snapshot=excluded.snapshot,updated=unixepoch()`).run(id, JSON.stringify(state))
  }

  favorites(id: string): Match[] {
    return this.db.query<{ card:string }, [string]>('SELECT card FROM favorites WHERE owner=? ORDER BY rowid DESC')
      .all(id).map(row => JSON.parse(row.card))
  }

  favorite(id: string, card: Match, save: boolean) {
    if (!save) this.db.query('DELETE FROM favorites WHERE owner=? AND listing=?').run(id, card.id)
    else this.db.query('INSERT OR REPLACE INTO favorites (owner,listing,card) VALUES (?,?,?)')
      .run(id, card.id, JSON.stringify(card))
  }

  receive(updateId: number) {
    return this.db.query('INSERT OR IGNORE INTO received_updates(id) VALUES (?)').run(updateId).changes === 1
  }

  prune() {
    this.db.exec('DELETE FROM received_updates WHERE received < unixepoch() - 172800')
  }
}
