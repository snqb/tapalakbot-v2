import type { Card } from '../domain'

const number = String.raw`\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?`
const scale = String.raw`(?:тыс(?:яч(?:а|и|у)?)?\.?|млн\.?|миллион(?:а|ов)?|[кk])`
const currency = String.raw`(?:сом(?:ов|а)?|kgs|кгс|usd|доллар(?:ов|а|ы)?|\$|eur|евро|€|rub|руб(?:лей|ля|ль)?\.?|₽|kzt|тенге|cny|юан(?:ей|я|ь))`
const amount = String.raw`(?:[$€₽]\s*)?${number}(?:\s*${scale})?(?:\s*${currency})?`
const cue = String.raw`(?:бюджет|цена|стоимость)(?:\s+(?:до|от))?|прайс|budget|до|от|макс(?:имум)?|мин(?:имум)?|дешевле|не\s+(?:дороже|более|менее)`
const expression = new RegExp(String.raw`(?<![\p{L}\d_\p{Sc}.,])(?:(?:бюджет\s+|цена\s+)?от\s*(?<from>${amount})\s+до\s*|(?:(?<cue>${cue})\s*[:—-]?\s*)?(?:(?<dash>${amount})\s*[-–—]\s*)?)(?<end>${amount})(?![\p{L}\d_]|[.,]\d)(?=\s*(?<following>[\p{L}\p{Sc}%°]+)?)`, 'giu')
const amountPattern = new RegExp(String.raw`^\s*([$€₽])?\s*(${number})(?:\s*(${scale}))?(?:\s*(${currency}))?\s*$`, 'iu')

export function normalizeCurrency(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const c = value.trim().toUpperCase()
  return c === 'СОМ' || c === 'КГС' ? 'KGS' : c
}
function currencyCode(value?: string): string | undefined {
  if (!value) return undefined
  if (/^(\$|usd|доллар)/iu.test(value)) return 'USD'
  if (/^(€|eur|евро)/iu.test(value)) return 'EUR'
  if (/^(₽|rub|руб)/iu.test(value)) return 'RUB'
  if (/^(kzt|тенге)/iu.test(value)) return 'KZT'
  if (/^(cny|юан)/iu.test(value)) return 'CNY'
  return 'KGS'
}
function parseAmount(text: string) {
  const match = amountPattern.exec(text)!
  const n = Number(match[2]!.replace(/[ \u00a0]/g, '').replace(',', '.'))
  const unit = match[3]?.toLowerCase()
  return { n, scale: unit ? (unit.startsWith('м') ? 1_000_000 : 1_000) : undefined, currency: currencyCode(match[4] ?? match[1]) }
}
export function parseBudget(text: string): { query: string; priceMin?: number; priceMax?: number; currency?: string; mixed?: boolean } {
  let min: number | undefined, max: number | undefined, unit: string | undefined, mixed = false
  const query = text.replace(expression, (...args: unknown[]) => {
    const groups = args.at(-1) as Record<string, string | undefined>
    const right = parseAmount(groups.end!)
    const left = groups.from || groups.dash ? parseAmount((groups.from ?? groups.dash)!) : undefined
    const next = groups.following?.toLowerCase()
    if ((!right.currency && !left?.currency && next && !['в', 'во', 'с', 'со', 'на', 'для', 'по', 'от', 'до', 'без', 'и', 'или', 'торг'].includes(next)) ||
        !(groups.cue || groups.from || right.currency || right.scale || (left && (left.currency || left.scale || (left.n >= 1000 && right.n >= 1000))))) return args[0] as string
    const end = right.n * (right.scale ?? 1)
    const start = left && left.n * (left.scale ?? (!left.currency && left.n <= right.n ? right.scale : undefined) ?? 1)
    if (!Number.isSafeInteger(end) || (start !== undefined && (!Number.isSafeInteger(start) || start > end))) return args[0] as string
    const foundUnit = right.currency ?? left?.currency
    if ((left?.currency && right.currency && left.currency !== right.currency) || (unit && foundUnit && unit !== foundUnit)) mixed = true
    if (foundUnit) unit = foundUnit
    if (start !== undefined) { min = start; max = end }
    else if (groups.cue && /(?:от|мин(?:имум)?|менее)$/iu.test(groups.cue)) min = end
    else max = end
    return ' '
  }).replace(/[ \t]{2,}/g, ' ').trim()
  return { query, priceMin: min, priceMax: max, currency: unit, mixed }
}
export function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || !/^\d+(?:[ \u00a0]\d{3})*(?:[.,]\d{1,2})?$/.test(value.trim())) return undefined
  return Number(value.trim().replace(/[ \u00a0]/g, '').replace(',', '.'))
}
export function comparable(card: Card, currency: string): number | undefined {
  const c = normalizeCurrency(card.currency)
  if (currency === 'KGS') return numeric(card.priceKgs) ?? (c === 'KGS' ? numeric(card.price) : undefined)
  return c === currency ? numeric(card.price) : undefined
}
export function textPrice(card: Card): { quote: string; amount: number; currency: string } | undefined {
  if (card.price != null || card.priceKgs != null) return undefined
  const re = /(?:^|(?<=[.!?;\n]))[ \t]*((?:цена|стоимость(?:[ \t]+аренды)?)[ \t]*[:—-]?[ \t]*(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)[ \t]*(сом(?:ов|а)?|KGS|USD|доллар(?:ов|а)?|\$)(?:[ \t]+в[ \t]+месяц)?)(?=[ \t]*(?:[.!?;](?!\d)|\n|$))/giu
  const matches = [...card.desc.matchAll(re)]
  if (matches.length !== 1) return undefined
  const m = matches[0]!, n = Number(m[2]!.replace(/[ \u00a0]/g, ''))
  return n > 0 ? { quote: m[1]!, amount: n, currency: currencyCode(m[3])! } : undefined
}
