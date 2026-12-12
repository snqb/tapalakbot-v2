import { recordCall } from '../commerce/usage'
import { z } from 'zod'
import type { Session } from '../domain'

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
export type Source = { id: string; title: string; url: string; text: string }
export type Excerpt = { id: string; sourceId: string; quote: string }
const sourceSchema = z.object({ id: z.string().regex(/^r[1-9]\d*$/), title: z.string().min(1), url: z.string().url(), text: z.string().min(1) })
const storeSchema = z.object({ taskId: z.string(), sources: z.array(sourceSchema), photos: z.record(z.string(), z.unknown()).default({}), strategy: z.unknown().optional() })
export type AdviceStore = z.infer<typeof storeSchema>
export function current(session: Session): AdviceStore {
  const taskId = session.request?.taskId
  if (!taskId) throw new Error('No current buying request')
  const parsed = storeSchema.safeParse(session.advice)
  return parsed.success && parsed.data.taskId === taskId ? parsed.data : { taskId, sources: [], photos: {} }
}
export function save(session: Session, data: AdviceStore) { session.advice = data }
export function excerpts(source: Source): Excerpt[] {
  const result: Excerpt[] = []
  for (let start = 0; start < source.text.length;) {
    let end = Math.min(start + 800, source.text.length)
    if (end < source.text.length) { const gap = source.text.lastIndexOf(' ', end); if (gap > start) end = gap }
    const quote = source.text.slice(start, end).trim()
    if (quote) result.push({ id: `${source.id}e${result.length + 1}`, sourceId: source.id, quote })
    start = end; while (source.text[start] === ' ') start++
  }
  return result
}
export function resolve(sources: Source[], ids: string[]): Excerpt[] | null {
  const byId = new Map(sources.flatMap(excerpts).map(e => [e.id, e]))
  const found = ids.map(id => byId.get(id))
  return found.every((e): e is Excerpt => !!e) ? found : null
}
export function writerText(s: string): string {
  return s.replace(/https?:\/\/\S+|www\.\S+/gi, '[ссылка удалена]')
    .replace(/(?:\b(?:price|cost|цена|стоимость)\s*[:—-]?\s*[\d\s.,]+(?:\s*(?:сом\w*|kgs|usd|руб\w*))?|[\d\s.,]+\s*(?:сом(?:ов|а)?|kgs|usd|руб(?:лей|ля)?|₽|\$|€))/giu, '[цена удалена]')
}
export function validUrl(raw: string): boolean {
  try { const u = new URL(raw); return u.protocol === 'https:' && !u.username && !u.password && !u.port && !/^(localhost|.*\.localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(u.hostname) && !/(^|\.)(lalafo|olx|ebay|craigslist|facebook|instagram|marketplace)(\.|$)/i.test(u.hostname) } catch { return false }
}
const exaResponse = z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), text: z.string().optional(), contents: z.string().optional() })) })
export async function research(session: Session, args: { query: string }, fetcher: Fetcher = fetch) {
  const store = current(session)
  if (!args.query?.trim() || args.query.length > 1000) return { status: 'invalid' as const }
  const key = process.env.EXA_API_KEY
  if (!key) return { status: 'unavailable' as const }
  let cost:unknown
  try {
    const response = await fetcher('https://api.exa.ai/search', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ query: args.query.trim(), type: 'auto', numResults: 4, contents: { text: { maxCharacters: 2400 } } }), signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new Error('Research provider unavailable')
    const raw = await response.json() as {costDollars?:{total?:unknown}} | null
    cost = raw?.costDollars?.total
    const parsed = exaResponse.parse(raw)
    const sources = [...store.sources]
    const added: Source[] = []
    for (const row of parsed.results.slice(0, 4)) {
      const text = (row.text ?? row.contents ?? '').trim(), title = row.title.trim()
      if (!text || !title || !validUrl(row.url)) continue
      let source = sources.find(s => s.url === row.url)
      if (!source) { source = { id: `r${Math.max(0, ...sources.map(s => Number(s.id.slice(1)))) + 1}`, title: title.slice(0, 300), url: row.url, text: text.slice(0, 2400) }; sources.push(source) }
      if (!added.includes(source)) added.push(source)
    }
    if (!added.length) return { status: 'unavailable' as const }
    save(session, { ...store, sources })
    return { status: 'ok' as const, sources: added.map(s => ({ id: s.id, title: writerText(s.title), excerpts: excerpts(s).map(e => ({ id: e.id, quote: writerText(e.quote) })) })) }
  } catch { return { status: 'unavailable' as const } }
  finally { recordCall('exa',cost) }
}
