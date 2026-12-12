type Quotes = { asOf: string; rates: Record<string, number> }
export type KgsBounds = { priceMin?: number; priceMax?: number; asOf: string }
let cache: { day: string; until: number; quotes?: Quotes } | undefined

function todayBishkek(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bishkek', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
function parseFeed(xml: string, today: string): Quotes | undefined {
  const date = /<CurrencyRates\b[^>]*\bDate=["'](\d{2})\.(\d{2})\.(\d{4})["']/i.exec(xml)
  if (!date || !/<\/CurrencyRates\s*>/i.test(xml)) return undefined
  const asOf = `${date[3]}-${date[2]}-${date[1]}`
  const difference = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000
  if (!Number.isFinite(difference) || difference < 0 || difference > 7 || new Date(`${asOf}T00:00:00Z`).toISOString().slice(0, 10) !== asOf) return undefined
  const rates: Record<string, number> = {}
  for (const match of xml.matchAll(/<Currency\b[^>]*\bISOCode=["']([A-Z]{3})["'][^>]*>([\s\S]*?)<\/Currency>/g)) {
    const nominal = Number(/<Nominal>\s*([^<]+)\s*<\/Nominal>/i.exec(match[2]!)?.[1]?.replace(',', '.'))
    const value = Number(/<Value>\s*([^<]+)\s*<\/Value>/i.exec(match[2]!)?.[1]?.replace(',', '.'))
    if (nominal > 0 && value > 0 && Number.isFinite(value / nominal)) rates[match[1]!] = value / nominal
  }
  return { asOf, rates }
}
export async function kgsBounds(currency: string, min?: number | null, max?: number | null) {
  const day = todayBishkek(), now = Date.now()
  if (!cache || cache.day !== day || cache.until <= now) {
    let quotes: Quotes | undefined
    try {
      const response = await fetch('https://www.nbkr.kg/XML/daily.xml', { signal: AbortSignal.timeout(3000) })
      if (response.ok) quotes = parseFeed(await response.text(), day)
    } catch { /* An unavailable rate is not a zero rate. */ }
    cache = { day, until: now + (quotes ? 3600000 : 300000), quotes }
  }
  const rate = cache.quotes?.rates[currency]
  if (!rate) return undefined
  return { priceMin: min == null ? undefined : min * rate, priceMax: max == null ? undefined : max * rate, asOf: cache.quotes!.asOf }
}
