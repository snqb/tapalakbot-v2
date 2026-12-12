import type { Database } from 'bun:sqlite'
import type { Card, Match, Owner, Search, Track } from '../domain'
import { fetchPage, normalize } from '../market/provider'
import { entitled } from './manage'
import { checkedAt, rowOwner, spec, strings, track, type Row } from './store'

const categories: [string, string[]][] = [
  ['iPhone', ['iPhone 13', 'iPhone 14', 'iPhone 15']], ['Samsung', ['Samsung Galaxy S24', 'Samsung S23', 'Samsung A54']],
  ['MacBook', ['MacBook Air', 'MacBook Pro', 'макбук']], ['iPad', ['iPad', 'iPad Air', 'iPad Pro']],
  ['Наушники', ['AirPods', 'AirPods Pro', 'Sony WH']], ['PlayStation', ['PlayStation 5', 'PS5', 'PlayStation 4']],
  ['Ноутбуки', ['ноутбук', 'laptop', 'ThinkPad']], ['Видеокарты', ['RTX 4060', 'RTX 4070', 'RTX 3060']],
  ['Велосипеды', ['велосипед', 'bicycle', 'mountain bike']], ['Телевизоры', ['Телевизор Samsung', 'Телевизор LG', 'Smart TV']],
]
export class Engine {
  private ticking = false
  private scanning = false
  constructor(private db: Database, private search: Search, private notify: (owner: Owner, track: Track, cards: Match[]) => Promise<number | undefined>, private pro: (userId: number) => boolean) {
    db.transaction(() => {
      const count = db.query<{ n: number }, []>('SELECT COUNT(*) n FROM monitor_categories').get()!.n
      if (!count) for (const [name, queries] of categories) db.run('INSERT INTO monitor_categories (name, queries, city_id) VALUES (?,?,103184)', [name, JSON.stringify(queries)])
    })()
  }
  get scanRunning() { return this.scanning }
  private current(row: Row) {
    const r = this.db.query<Row, [number]>('SELECT * FROM user_tracks WHERE id=?').get(row.id)
    return !!r && r.enabled === 1 && r.monitor_revision === row.monitor_revision
  }
  async tick() {
    if (this.ticking) return
    this.ticking = true
    try {
      const rows = this.db.query<Row, []>('SELECT * FROM user_tracks WHERE enabled=1 ORDER BY last_checked_at, id').all()
      for (const row of rows) {
        try { await this.check(row) } catch { /* a failed subscription remains due for recovery */ }
      }
    } finally { this.ticking = false }
  }
  private async check(row: Row) {
    const owner = rowOwner(row)
    if (!owner || !this.current(row) || !entitled(this.db, row, owner.userId, this.pro(owner.userId))) return
    const minutes = row.monitor_legacy ? track(row).minutes : Math.max(track(row).minutes, this.pro(owner.userId) ? 15 : 1440)
    const last = checkedAt(row)
    if (!row.monitor_due && last !== undefined && Date.now() < last + minutes * 60_000) return
    const seen = this.db.query<{ item_id: string | number }, [number]>('SELECT item_id FROM track_seen_items WHERE track_id=?').all(row.id).map(x => String(x.item_id))
    const saved = spec(row)
    const result = await this.search({ ...saved, budgetOverride: true, allowRentalLeads: false, excludedIds: [...new Set([...(saved.excludedIds ?? []), ...seen])] })
    if (!this.current(row) || !entitled(this.db, row, owner.userId, this.pro(owner.userId)) || result.collection.failedQueries > 0) return
    const seenSet = new Set(seen), accepted = new Set(result.cards.map(c => c.id))
    const rejected = result.candidates.filter(c => !accepted.has(c.id) && !seenSet.has(c.id))
    const filtered = row.monitor_direct_only === 1 ? result.cards.filter(c => c.decision.fit !== 'direct' && !seenSet.has(c.id)) : []
    this.db.transaction(() => {
      const insert = this.db.query('INSERT OR IGNORE INTO track_seen_items (track_id,item_id,rejected) VALUES (?,?,?)')
      for (const c of rejected) insert.run(row.id, c.id, 1)
      for (const c of filtered) insert.run(row.id, c.id, 2)
    })()
    const batch: Match[] = []
    for (const card of result.cards) {
      if (seenSet.has(card.id) || (row.monitor_direct_only === 1 && card.decision.fit !== 'direct')) continue
      batch.push(card)
      if (batch.length === 5) break
    }
    if (!batch.length) {
      if (this.current(row)) this.db.run("UPDATE user_tracks SET last_checked_at=datetime('now'), monitor_due=0 WHERE id=?", [row.id])
      return
    }
    if (!this.current(row) || !entitled(this.db, row, owner.userId, this.pro(owner.userId))) return
    const message = await this.notify(owner, track(row), batch)
    if (!Number.isSafeInteger(message) || message! <= 0) return
    this.db.transaction(() => {
      // A successful delivery remains positive even if the filter changed while sending.
      if (!this.db.query('SELECT 1 FROM user_tracks WHERE id=?').get(row.id)) return
      const insert = this.db.query('INSERT INTO track_seen_items (track_id,item_id,rejected) VALUES (?,?,0) ON CONFLICT(track_id,item_id) DO UPDATE SET rejected=0')
      for (const c of batch) insert.run(row.id, c.id)
      // Leave overflow unseen for the next scheduled check, not the next minute.
      if (this.current(row)) this.db.run("UPDATE user_tracks SET last_checked_at=datetime('now'), monitor_due=0, notify_count=notify_count+1 WHERE id=?", [row.id])
    })()
  }
  async scan() {
    if (this.scanning) throw new Error('Scan already running')
    this.scanning = true
    try {
      const rows = this.db.query<{ id: number; name: string; queries: string; city_id: number | null }, []>('SELECT id,name,queries,city_id FROM monitor_categories WHERE enabled=1').all()
      let failures = 0
      for (const category of rows) {
        try {
          const queries = strings(category.queries)
          if (!queries.length) { failures++; continue }
          const cards = new Map<string, Card>()
          for (const query of queries) {
            const page = await fetchPage({ query, cityId: category.city_id, page: 1, perPage: 40 })
            for (const raw of page.items) {
              const card = normalize(raw)
              if (card) cards.set(card.id, card)
            }
          }
          this.db.transaction(() => {
            for (const card of cards.values()) {
              if (!/^\d+$/.test(card.id) || !card.price || card.price <= 50 || card.price >= 500000 || !card.currency) continue
              this.db.run(`INSERT INTO monitor_items (id,category_id,title,url,current_price,currency,image_url,city) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,url=excluded.url,current_price=excluded.current_price,currency=excluded.currency,image_url=excluded.image_url,city=excluded.city,last_seen=datetime('now')`, [card.id, category.id, card.title, card.url, card.price, card.currency, card.images[0] ?? null, card.city ?? null])
              this.db.run('INSERT INTO monitor_snapshots (item_id,price,currency) VALUES (?,?,?)', [card.id, card.price, card.currency.toUpperCase()])
            }
          })()
        } catch { failures++ }
      }
      if (failures) throw new Error('One or more scan categories failed')
    } finally { this.scanning = false }
  }
}
