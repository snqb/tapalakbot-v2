import type { Database } from 'bun:sqlite'
import type { Manage, Owner, Spec, TrackCommand } from '../domain'
import { ownerValid, owns, spec, track, type Row } from './store'

const fields: (keyof Spec)[] = ['userWant', 'queries', 'priceMin', 'priceMax', 'budgetCurrency', 'cityId', 'rentalCategory', 'compareBy', 'excludedIds', 'feedback', 'allowRentalLeads', 'budgetOverride']
export function userRows(db: Database, userId: number): Row[] {
  const prefix = `tg-${userId}`
  return db.query<Row, [string, string, string]>('SELECT * FROM user_tracks WHERE user_id=? OR (user_id>=? AND user_id<?) ORDER BY id').all(prefix, `${prefix}:`, `${prefix};`)
}
export function entitled(db: Database, row: Row, userId: number, pro: boolean): boolean {
  if (row.monitor_legacy || pro) return true
  const active = userRows(db, userId).filter(r => r.enabled === 1)
  return active.find(r => r.monitor_legacy) ? false : active[0]?.id === row.id
}
function valid(s: Spec): boolean {
  return typeof s.userWant === 'string' && !!s.userWant.trim() && Array.isArray(s.queries) && s.queries.length > 0 && s.queries.length <= 3 && s.queries.every(q => typeof q === 'string' && !!q.trim()) &&
    [s.priceMin, s.priceMax].every(n => n == null || (typeof n === 'number' && Number.isFinite(n) && n >= 0)) &&
    (s.priceMin == null || s.priceMax == null || s.priceMin <= s.priceMax) &&
    (!(s.priceMin != null || s.priceMax != null) || (typeof s.budgetCurrency === 'string' && /^[A-Z]{3}$/.test(s.budgetCurrency))) &&
    (s.cityId == null || (Number.isSafeInteger(s.cityId) && s.cityId > 0)) &&
    [s.excludedIds, s.compareBy, s.feedback].every(v => v === undefined || (Array.isArray(v) && v.every(x => typeof x === 'string')))
}
function merged(old: Spec | undefined, cmd: TrackCommand): Spec {
  const result: Record<string, unknown> = { ...old }
  for (const key of fields) if (Object.hasOwn(cmd, key)) result[key] = cmd[key]
  return result as unknown as Spec
}
function saveValues(s: Spec) {
  return [s.userWant.trim(), JSON.stringify(s.queries), s.priceMin ?? null, s.priceMax ?? null, s.budgetCurrency ?? null, s.cityId ?? null, s.rentalCategory ?? null, JSON.stringify(s.excludedIds ?? []), JSON.stringify(s)] as const
}
export function manage(db: Database, o: Owner, cmd: TrackCommand, pro: (id: number) => boolean): ReturnType<Manage> {
  if (!ownerValid(o)) return { tracks: [], error: 'Invalid owner' }
  const premium = pro(o.userId), min = premium ? 15 : 1440, limit = premium ? 10 : 1
  const present = (r: Row) => {
    const saved = track(r)
    return {
      ...saved, effectiveEnabled: !!r.enabled && entitled(db, r, o.userId, premium),
      effectiveMinutes: r.monitor_legacy ? saved.minutes : Math.max(saved.minutes, min),
      scheduleRevision: r.monitor_legacy ? undefined : r.monitor_revision,
    }
  }
  const owned = () => db.query<Row, [string]>('SELECT * FROM user_tracks WHERE user_id=? ORDER BY id DESC').all(o.id).filter(r => owns(r, o))
  const list = () => owned().map(present)
  const fail = (error: string): ReturnType<Manage> => ({ tracks: list(), error })
  if (cmd.action === 'list') return { tracks: list() }
  if (cmd.action === 'create') {
    const s = merged(undefined, cmd), minutes = cmd.minutes ?? min
    if (!valid(s) || !Number.isSafeInteger(minutes) || minutes < min || minutes > 43200 || (cmd.directOnly !== undefined && typeof cmd.directOnly !== 'boolean') || (cmd.seedIds !== undefined && (!Array.isArray(cmd.seedIds) || cmd.seedIds.some(x => typeof x !== 'string')))) return fail('Invalid subscription')
    return db.transaction(() => {
      if (userRows(db, o.userId).filter(r => r.enabled === 1).length >= limit) return fail('Active subscription limit reached')
      const row = db.query<Row, any[]>(`INSERT INTO user_tracks (user_id,chat_id,thread_id,title,queries,price_min,price_max,budget_currency,city_id,rental_category,excluded_ids,monitor_spec,monitor_minutes,monitor_legacy,monitor_direct_only) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?) RETURNING *`).get(o.id, String(o.chatId), o.threadId ?? null, ...saveValues(s), minutes, cmd.directOnly === undefined ? null : Number(cmd.directOnly))!
      const put = db.query('INSERT OR IGNORE INTO track_seen_items (track_id,item_id,rejected) VALUES (?,?,0)')
      for (const id of new Set(cmd.seedIds ?? [])) put.run(row.id, id)
      return { tracks: list(), track: present(row) }
    })()
  }
  const row = db.query<Row, [number, string]>('SELECT * FROM user_tracks WHERE id=? AND user_id=?').get(cmd.id ?? -1, o.id)
  if (row && !owns(row, o)) return fail('Subscription not found')
  if (!row) return fail('Subscription not found')
  if (cmd.action === 'stop') {
    db.transaction(() => { db.run('DELETE FROM track_seen_items WHERE track_id = ?', [row.id]); db.run('DELETE FROM user_tracks WHERE id = ?', [row.id]) })()
    const stopped = { ...present(row), enabled: false, effectiveEnabled: false }
    return { tracks: list(), track: stopped }
  }
  if (cmd.action === 'pause' || cmd.action === 'resume') {
    if (cmd.action === 'resume' && !row.enabled && userRows(db, o.userId).filter(r => r.enabled === 1).length >= limit) return fail('Active subscription limit reached')
    db.run('UPDATE user_tracks SET enabled = ?, monitor_revision = monitor_revision + 1 WHERE id = ?', [cmd.action === 'resume' ? 1 : 0, row.id])
  } else if (cmd.action === 'update') {
    const before = spec(row), s = merged(before, cmd), minutes = cmd.minutes ?? track(row).minutes
    if (!valid(s) || !Number.isSafeInteger(minutes) || (cmd.minutes !== undefined && (minutes < min || minutes > 43200)) || (cmd.directOnly !== undefined && typeof cmd.directOnly !== 'boolean')) return fail('Invalid subscription')
    const semantic = before.userWant !== s.userWant || JSON.stringify(before.queries) !== JSON.stringify(s.queries)
    if (semantic && !Object.hasOwn(cmd, 'rentalCategory')) s.rentalCategory = null
    const changed = JSON.stringify(before) !== JSON.stringify(s)
    const directOnly = cmd.directOnly === undefined ? row.monitor_direct_only : Number(cmd.directOnly)
    const filterChanged = (row.monitor_direct_only === 1) !== (directOnly === 1)
    db.transaction(() => {
      db.run(`UPDATE user_tracks SET title=?,queries=?,price_min=?,price_max=?,budget_currency=?,city_id=?,rental_category=?,excluded_ids=?,monitor_spec=?,monitor_minutes=?,monitor_direct_only=?,category_id=CASE WHEN ? THEN NULL ELSE category_id END,monitor_due=CASE WHEN ? THEN 1 ELSE monitor_due END,monitor_revision=monitor_revision+1 WHERE id=?`, [...saveValues(s), minutes, directOnly, semantic ? 1 : 0, changed || filterChanged ? 1 : 0, row.id])
      if (changed) db.run('DELETE FROM track_seen_items WHERE track_id=? AND rejected IN (1,-1,2)', [row.id])
      else if (row.monitor_direct_only === 1 && directOnly !== 1) db.run('DELETE FROM track_seen_items WHERE track_id=? AND rejected=2', [row.id])
    })()
  } else return fail('Invalid action')
  const updated = db.query<Row, [number]>('SELECT * FROM user_tracks WHERE id=?').get(row.id)!
  return { tracks: list(), track: present(updated) }
}
