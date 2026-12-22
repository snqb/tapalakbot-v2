import type { Card } from '../domain'
import { numeric } from './budget'

type Row = Record<string, unknown>
export interface PageRequest { query?: string; categoryId?: number; cityId?: number | null; page: number; perPage: number; priceMin?: number; priceMax?: number }
export interface Page { items: Row[]; hasMore: boolean; total?: number }
const headers = { Accept: 'application/json, text/plain, */*', Device: 'pc', Language: 'ru_RU', 'Country-Id': '12', 'X-Cache-Bypass': 'yes', 'User-Agent': 'Mozilla/5.0' }

export async function detailParams(id:string, signal:AbortSignal) {
  if (!/^\d+$/.test(id)) return
  const response = await fetch(`https://lalafo.kg/api/search/v3/feed/details/${id}?fields=id%2Cparams`, {
    headers, signal:AbortSignal.any([signal,AbortSignal.timeout(6000)]),
  })
  if (!response.ok) return
  const data:unknown = await response.json()
  if (data && typeof data === 'object' && 'id' in data && String(data.id) === id &&
      'params' in data && Array.isArray(data.params)) return data.params
}
export async function fetchPage(request: PageRequest, signal?: AbortSignal): Promise<Page> {
  const url = new URL('https://lalafo.kg/api/search/v3/feed/search')
  const params: Record<string, string | number | null | undefined> = { expand: 'url', page: request.page, 'per-page': request.perPage, q: request.query, category_id: request.categoryId, city_id: request.cityId, 'price[from]': request.priceMin, 'price[to]': request.priceMax }
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value))
  const timeout = AbortSignal.timeout(20_000)
  const response = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) throw new Error('Lalafo provider unavailable')
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !Array.isArray((body as Row).items)) throw new Error('Invalid Lalafo provider response')
  const object = body as Row, meta = object._meta && typeof object._meta === 'object' ? object._meta as Row : {}
  return { items: (object.items as unknown[]).filter((item): item is Row => !!item && typeof item === 'object' && !Array.isArray(item)), hasMore: meta.hasMore === true || meta.has_more === true, total: typeof meta.totalCount === 'number' ? meta.totalCount : undefined }
}
export async function probe(): Promise<boolean> {
  try { await fetchPage({ query: 'телефон', page: 1, perPage: 1 }); return true } catch { return false }
}
function httpUrl(value: unknown, listing = false): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  if (listing && !value.startsWith('/') && !/^https?:\/\//i.test(value)) return undefined
  try {
    const url = listing ? new URL(value, 'https://lalafo.kg') : new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return undefined
    if (listing && (url.hostname !== 'lalafo.kg' || (url.port && url.port !== '443'))) return undefined
    if (listing) url.protocol = 'https:'
    return url.href
  } catch { return undefined }
}
function image(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const row = value as Row
    value = row.original_url ?? row.originalUrl ?? row.url ?? row.image_url ?? row.thumbnail_url
  }
  return httpUrl(value)
}
function text(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (value && typeof value === 'object') {
    const obj = value as Row
    const name = obj.name ?? obj.title ?? obj.value
    return typeof name === 'string' || typeof name === 'number' ? String(name) : undefined
  }
  return undefined
}
export function normalize(row: Row): Card | undefined {
  const id = row.id
  const url = httpUrl(row.url ?? row.canonical_url ?? row.canonicalUrl, true)
  if ((typeof id !== 'string' && typeof id !== 'number') || String(id).trim() === '' || !url) return undefined
  const images = (Array.isArray(row.images) ? row.images : []).map(image).filter((x): x is string => !!x)
  if (!images.length) { const fallback = image(row.image) ?? image(row.image_url); if (fallback) images.push(fallback) }
  const national = row.national_price && typeof row.national_price === 'object' ? row.national_price as Row : undefined
  const nationalCurrency = national?.currency && typeof national.currency === 'object' ? (national.currency as Row).code : undefined
  const currency = typeof row.currency === 'object' && row.currency ? (row.currency as Row).code : row.currency
  const specs: Row = {}
  for (const key of ['year', 'mileage', 'engine', 'engine_volume', 'gearbox', 'transmission', 'fuel', 'fuel_type', 'body_type', 'drive', 'color', 'colour', 'brand', 'model']) {
    if (key in row) specs[key] = row[key]
  }
  return { ...specs, id: String(id), title: text(row.title) ?? '', desc: text(row.description ?? row.desc) ?? '', url, images,
    price: numeric(row.price), currency: text(currency), priceKgs: numeric(row.price_kgs ?? row.priceKgs ?? row.price_kgs_equivalent ?? (nationalCurrency === 'KGS' ? national?.price : undefined)),
    priceType: text(row.price_type), city: text(row.city ?? row.location), condition: text(row.condition),
    isNegotiable: typeof row.is_negotiable === 'boolean' ? row.is_negotiable : undefined,
    year: text(row.year), mileage: text(row.mileage), engine: text(row.engine ?? row.engine_volume), gearbox: text(row.gearbox ?? row.transmission), params: row.params ?? row.parameters ?? row.attributes }
}
