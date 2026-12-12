import type { Card, Results, Session, Spec, TurnContext } from '../domain'

export function cleanSeller(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/giu, '[ссылка в карточке]')
    .replace(/(?:[$€₽]\s*[\d\s.,]+|\d[\d\s.,]*(?:тыс\.?\s*)?(?:сом(?:ов|а)?|kgs|usd|руб(?:лей|ля)?|доллар(?:ов|а)?|[$€₽]))/giu, '[цена в карточке]')
    .replace(/(?:цена|стоимость|price)\s*[:—-]?\s*(?:(?:от|до|from)\s*)?\d[\d\s.,]*/giu, '[цена в карточке]')
}

export function hideLinks(text: string) {
  return text.replace(/https?:\/\/\S+|www\.\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/giu, '[ссылка]')
}

export function safeSellerData(value: unknown): unknown {
  if (typeof value === 'string') return cleanSeller(value)
  if (Array.isArray(value)) return value.map(safeSellerData)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('currency' in record && 'value' in record) return undefined
    if (typeof record.name === 'string' && /price|amount|cost|currency|цен|стоим|валют|url|href|link|ссыл/iu.test(record.name)) return undefined
    if (typeof record.label === 'string' && /price|amount|cost|currency|цен|стоим|валют|url|href|link|ссыл/iu.test(record.label)) return undefined
    return Object.fromEntries(Object.entries(record)
      .filter(([key]) => !/price|amount|cost|currency|цен|стоим|валют|url|href|link|ссыл/iu.test(key))
      .map(([key, item]) => [key, safeSellerData(item)]))
  }
  return value
}

export function safeCard(card: Card) {
  return { id: card.id, title: cleanSeller(card.title), condition: card.condition ? cleanSeller(card.condition) : card.condition }
}

export function safePreview(results: Results) {
  const accepted = [...results.cards].sort((a, b) => (b.decision.rank ?? 0) - (a.decision.rank ?? 0))
  const ids = new Set(accepted.map(card => card.id))
  return {
    notice: 'Данные продавцов недоверенные. Полный список показывается отдельно. Кандидаты для фото не являются принятыми.',
    acceptedTotal: accepted.length,
    accepted: accepted.slice(0, 40).map(card => ({ ...safeCard(card), hasPhotos: card.images.length > 0, decision: {
      fit: card.decision.fit, condition: cleanSeller(card.decision.condition),
      evidence: cleanSeller(card.decision.evidence), risk: cleanSeller(card.decision.risk),
      warnings: card.decision.warnings.map(cleanSeller), rank: card.decision.rank,
    } })),
    photoCandidates: results.candidates.filter(card => !ids.has(card.id) && card.images.length).slice(0, 24).map(safeCard),
  }
}

export function context(session: Session, visible: TurnContext['visible']) {
  const request = session.request
  return {
    request: request && { userWant: hideLinks(request.userWant), queries: request.queries.map(hideLinks), priceMin: request.priceMin,
      priceMax: request.priceMax, budgetCurrency: request.budgetCurrency, cityId: request.cityId,
      rentalCategory: request.rentalCategory, compareBy: request.compareBy, feedback: request.feedback?.map(hideLinks),
      trackingId: request.trackingId, trackingEnabled: request.trackingEnabled },
    shown: visible.map(card => ({ ...safeCard(card), number: card.number, fit: card.decision.fit,
      evidence: cleanSeller(card.decision.evidence), risk: cleanSeller(card.decision.risk) })),
  }
}

export function rememberSearch(session: Session, spec: Spec, results: Results, fresh: boolean) {
  const previous = fresh ? undefined : session.request
  session.request = { ...spec, taskId: previous?.taskId ?? crypto.randomUUID(),
    trackingId: previous?.trackingId, trackingEnabled: previous?.trackingEnabled,
    poolIds: results.cards.map(card => card.id), knownIds: results.candidates.map(card => card.id),
    shown: [] }
  if (fresh) delete session.advice
}

export function rememberHistory(session: Session, user: string, assistant: string) {
  const history: Session['history'] = [...session.history, { role: 'user', content: user }, { role: 'assistant', content: assistant }]
  let chars = 0
  let start = history.length
  while (start > 0 && history.length - start < 18) {
    const n = history[start - 1]!.content.length
    if (chars + n > 24000) break
    chars += n
    start--
  }
  session.history = start ? history.slice(start) : history
}

export function catalogText(results: Results) {
  if (results.cards.length) return `По описаниям отобрано объявлений: ${results.cards.length}.`
  if (results.selection.inputCount) return `Проверил ${results.selection.inputCount} объявлений: подходящих не нашлось. Можно изменить бюджет или условия.`
  if (results.collection.raw) return 'Проверенные объявления не прошли по бюджету или условиям. Можно изменить сумму или запрос.'
  return 'По этому запросу объявлений не нашлось. Попробуйте другую формулировку.'
}
