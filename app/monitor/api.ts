import type { Database } from 'bun:sqlite'
import { timingSafeEqual } from 'node:crypto'
import type { Engine } from './engine'

export async function handle(db: Database, engine: Engine, req: Request): Promise<Response> {
  const url = new URL(req.url), path = url.pathname
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  if (req.method === 'POST' && path === '/scan') {
    const token = process.env.MONITOR_ADMIN_TOKEN, header = req.headers.get('authorization') ?? ''
    const expected = Buffer.from(`Bearer ${token ?? ''}`), actual = Buffer.from(header)
    if (!token || expected.length !== actual.length || !timingSafeEqual(expected, actual)) return json({ error: 'Forbidden' }, 403)
    if (engine.scanRunning) return json({ error: 'Scan already running' }, 409)
    void engine.scan().catch(() => {})
    return json({ status: 'scan started' }, 202)
  }
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)
  const q = (sql: string, ...params: (string | number)[]) => db.query(sql).all(...params)
  const stats = () => ({
    categories: (db.query<{ n: number }, []>('SELECT COUNT(*) n FROM monitor_categories WHERE enabled=1').get())!.n,
    items: (db.query<{ n: number }, []>('SELECT COUNT(*) n FROM monitor_items').get())!.n,
    snapshots: (db.query<{ n: number }, []>('SELECT COUNT(*) n FROM monitor_snapshots').get())!.n,
    'last-scan': db.query<{ t: string | null }, []>('SELECT MAX(scanned_at) t FROM monitor_snapshots').get()!.t,
    'price-range': db.query("SELECT MIN(current_price) min_price,MAX(current_price) max_price,AVG(current_price) avg_price FROM monitor_items WHERE UPPER(currency)='KGS' AND current_price>0 AND current_price<500000").get(),
  })
  if (path === '/health') return json({ status: 'ok', scanner: { running: engine.scanRunning }, db: stats() })
  if (path === '/prices/stats') return json({ ...stats(), scanner: { running: engine.scanRunning } })
  if (path === '/prices') {
    const category = url.searchParams.get('category'), term = url.searchParams.get('q')?.trim() ?? ''
    if (category && !/^\d+$/.test(category)) return json({ error: 'Invalid category' }, 400)
    const categories = q('SELECT id,name FROM monitor_categories WHERE enabled=1 ORDER BY id')
    const items = q(`SELECT i.id,i.title,i.current_price price,i.currency,i.url,i.city,c.id category_id,c.name category FROM monitor_items i JOIN monitor_categories c ON c.id=i.category_id WHERE c.enabled=1 AND UPPER(i.currency)='KGS' AND i.current_price>0 AND i.current_price<500000 AND (?='' OR i.title LIKE ?) AND (?='' OR c.id=?) ORDER BY i.current_price LIMIT 100`, term, `%${term}%`, category ?? '', category ?? '')
    return json({ categories, query: term, category: category ? Number(category) : null, count: items.length, items })
  }
  if (path === '/prices/categories') return json({ categories: q(`SELECT c.id,c.name,COUNT(i.id) item_count,AVG(i.current_price) avg_price,MIN(i.current_price) min_price,MAX(i.current_price) max_price,(SELECT COUNT(*) FROM monitor_snapshots s JOIN monitor_items si ON si.id=s.item_id WHERE si.category_id=c.id AND s.currency='KGS') snapshots FROM monitor_categories c LEFT JOIN monitor_items i ON i.category_id=c.id AND UPPER(i.currency)='KGS' AND i.current_price>0 AND i.current_price<500000 WHERE c.enabled=1 GROUP BY c.id ORDER BY c.id`) })
  if (path === '/prices/deals') {
    const deals = q(`WITH s AS (SELECT item_id,AVG(price) avg_price,MIN(price) min_price,COUNT(*) samples FROM monitor_snapshots WHERE currency='KGS' GROUP BY item_id HAVING COUNT(*)>=2) SELECT i.id,i.title,i.current_price price,i.currency,i.url,c.name category,s.avg_price,ROUND((1-i.current_price/s.avg_price)*100,1) discount_pct,s.samples FROM s JOIN monitor_items i ON i.id=s.item_id JOIN monitor_categories c ON c.id=i.category_id WHERE UPPER(i.currency)='KGS' AND i.current_price>0 AND i.current_price<500000 AND i.current_price<s.avg_price*0.8 ORDER BY discount_pct DESC LIMIT 20`)
    return json({ deals, count: deals.length })
  }
  if (path === '/prices/trending' || path === '/prices/start') {
    const cats = db.query<{ id: number; name: string }, []>('SELECT id,name FROM monitor_categories WHERE enabled=1').all()
    const trending = Object.fromEntries(cats.map(c => { const items = q(`SELECT i.id,i.title,i.current_price price,i.currency,i.url,i.city,i.image_url image,(SELECT MIN(price) FROM monitor_snapshots WHERE item_id=i.id AND currency='KGS') min_price,(SELECT MAX(price) FROM monitor_snapshots WHERE item_id=i.id AND currency='KGS') max_price,(SELECT COUNT(*) FROM monitor_snapshots WHERE item_id=i.id AND currency='KGS') snapshots FROM monitor_items i WHERE i.category_id=? AND UPPER(i.currency)='KGS' AND i.current_price>0 AND i.current_price<500000 ORDER BY i.current_price LIMIT 10`, c.id); return [c.name, { count: items.length, items }] }))
    return json({ trending, ...(path === '/prices/start' ? stats() : {}) })
  }
  if (path === '/prices/search') {
    const term = url.searchParams.get('q')?.trim()
    if (!term) return json({ error: 'Missing ?q= parameter' }, 400)
    const items = q(`SELECT i.id,i.title,i.current_price price,i.currency,i.url,c.name category FROM monitor_items i JOIN monitor_categories c ON c.id=i.category_id WHERE i.title LIKE ? AND UPPER(i.currency)='KGS' AND i.current_price>0 AND i.current_price<500000 ORDER BY i.current_price LIMIT 20`, `%${term}%`)
    return json({ query: term, count: items.length, items })
  }
  const history = /^\/prices\/history\/(\d+)$/.exec(path)
  if (history) {
    const id = history[1]!
    const item = q('SELECT i.id,i.title,i.url,i.current_price,c.name category FROM monitor_items i JOIN monitor_categories c ON c.id=i.category_id WHERE i.id=?', id)[0] ?? null
    const entries = q('SELECT price,currency,scanned_at date FROM monitor_snapshots WHERE item_id=? ORDER BY scanned_at', id)
    return json({ item, history: entries, count: entries.length })
  }
  const category = /^\/prices\/category\/(\d+)$/.exec(path)
  if (category) {
    const id = category[1]!
    const items = q("SELECT id,title,current_price price,currency,url,city FROM monitor_items WHERE category_id=? AND UPPER(currency)='KGS' AND current_price>0 AND current_price<500000 ORDER BY current_price", id)
    const history = q("SELECT DATE(s.scanned_at) day,AVG(s.price) avg_price,MIN(s.price) min_price,MAX(s.price) max_price,COUNT(DISTINCT s.item_id) items,'KGS' currency FROM monitor_snapshots s JOIN monitor_items i ON i.id=s.item_id WHERE i.category_id=? AND s.currency='KGS' GROUP BY DATE(s.scanned_at) ORDER BY day DESC LIMIT 30", id)
    return json({ items, history, count: items.length })
  }
  return json({ error: 'Not found' }, 404)
}
