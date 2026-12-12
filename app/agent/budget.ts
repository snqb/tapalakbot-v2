import type { Spec } from '../domain'
import { parseBudget } from '../market/budget'

type Arguments = { price_min?: number | null; price_max?: number | null; price_currency?: string | null; clear_budget?: boolean }

export function resolveBudget(text: string, previous: Spec | undefined, args: Arguments):
  { priceMin: number | null; priceMax: number | null; budgetCurrency?: string; budgetOverride: true } | { clarification: string } {
  const parsed = parseBudget(text)
  if (parsed.mixed) return { clarification: 'В какой валюте задать обе границы бюджета?' }
  const clear = args.clear_budget && /без\s+(?:ограничени|бюджет)|(?:убер|сним|отмен|не\s+учитыва).{0,25}(?:бюджет|цен)/iu.test(text)
  const qualified = /(?:бюджет|цен[аыуе]?|стоимость|до|от|максимум|минимум|дешевле|не\s+(?:дороже|более|менее))\s*[:—-]?\s*[$€₽]?\s*\d/iu.test(text)
  const amountOnly = !parsed.query || /^\s*\d[\d\s.,]*\s*$/u.test(text)
  const supplied = [args.price_min, args.price_max].filter((n): n is number => n != null)
  const stated = parsed.priceMin != null || parsed.priceMax != null
  const matching = supplied.some(n => n === parsed.priceMin || n === parsed.priceMax)
  const allow = stated && (!previous || qualified || amountOnly || matching)
  let priceMin = previous?.priceMin ?? null, priceMax = previous?.priceMax ?? null
  let unit = previous?.budgetCurrency
  if (clear) { priceMin = null; priceMax = null; unit = undefined }
  else if (allow) {
    const nextUnit = parsed.currency ?? previous?.budgetCurrency ?? 'KGS'
    if (unit && nextUnit !== unit) { priceMin = null; priceMax = null }
    priceMin = parsed.priceMin ?? priceMin
    priceMax = parsed.priceMax ?? priceMax
    unit = nextUnit
  } else if (amountOnly && supplied.length === 1 && /^\s*\d[\d\s.,]*\s*$/u.test(text)) {
    const amount = Number(text.replace(/\s/g, '').replace(',', '.'))
    if (amount === supplied[0]) {
      if (args.price_min != null) priceMin = amount
      if (args.price_max != null) priceMax = amount
      unit ??= 'KGS'
    }
  }
  if (priceMin != null && priceMax != null && priceMin > priceMax) return { clarification: 'Минимальная цена выше максимальной. Какие границы оставить?' }
  return { priceMin, priceMax, ...(unit ? { budgetCurrency: unit } : {}), budgetOverride: true }
}
