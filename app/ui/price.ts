import type { Match } from '../domain'
import { amount, unit } from './base'

// Only compare the displayed asking prices, never converted sort keys or quotes.
export function fixedUnit(card: Match) {
  if (card.budgetTextEvidence || !card.price || card.price < 0 || !Number.isSafeInteger(card.price)) return
  // Lalafo sends type 1 for both priced and negotiable listings.
  if (card.isNegotiable) return
  if (card.priceType === '1') {
    if (card.isNegotiable !== false) return
  } else if (card.priceType && !/^(?:fixed|exact)$/i.test(card.priceType)) return
  if (['price_conflict', 'rental_period_missing', 'rental_unconfirmed'].includes(card.decision.risk)) return
  return unit(card.currency) ?? undefined
}

type Offer = { card: Match; number: number }

// Equal copy does not establish a common seller, physical item or warranty.
// Even with identical text, don't point to an offer with different specs.
function signature(c: Match, currency: string) {
  return JSON.stringify([c.title, currency, c.city, c.condition, c.decision.condition, c.decision.warnings,
    c.params, c.comparisonParams, c.year, c.mileage, c.engine, c.gearbox, c.engine_volume,
    c.transmission, c.fuel, c.fuel_type, c.body_type, c.drive, c.color, c.colour, c.brand, c.model])
}

/** Only inspect the prefix that already fits. A hidden offer must never be a reference. */
export function cheaperCopies(rows: Offer[], end: number, rental: boolean) {
  if (rental || end < 2) return
  const descriptions = new Map<string, Offer[]>()
  for (let i = 0; i < end; i++) {
    const row = rows[i]!, c = row.card
    if (c.decision.fit !== 'direct' || c.decision.risk !== 'none' || !c.title.trim() || !c.desc.trim()) continue
    const group = descriptions.get(c.desc)
    if (group) group.push(row)
    else descriptions.set(c.desc, [row])
  }
  let hints: Map<number, string> | undefined
  for (const group of descriptions.values()) {
    if (group.length < 2) continue
    const cheapest = new Map<string, Offer>()
    const candidates = []
    for (const row of group) {
      const currency = fixedUnit(row.card)
      if (!currency) continue
      const key = signature(row.card, currency)
      const prior = cheapest.get(key)
      if (!prior || row.card.price! < prior.card.price!) cheapest.set(key, row)
      candidates.push({ row, key, currency })
    }
    for (const {row, key, currency} of candidates) {
      const lower = cheapest.get(key)!
      const gap = row.card.price! - lower.card.price!
      if (!gap || row.card.id === lower.card.id) continue
      hints ??= new Map()
      hints.set(row.number, `У № ${lower.number} цена ниже на ${amount(gap)} ${currency}. Заголовок и описание совпадают.`)
    }
  }
  return hints
}
