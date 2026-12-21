import type { Card, Match, Spec } from '../domain'
import type { Answer } from './validation'
import { SelectionUnavailable } from './transport'

const evidenceScores: Record<string, number> = { strong: 20, moderate: 10, weak: 2, missing: 0 }
const conditionScores: Record<string, number> = { new: 5, used: 3, damaged: -15, unknown: 0 }
const riskScores: Record<string, number> = { none: 0, missing: -8, suspicious: -18, rental_period_missing: -8 }

export function annotate(cards: Card[], answers: Record<string, Answer>, spec: Spec, bounded: boolean, start = 0, end = cards.length): Match[] {
  const selected: Match[] = []
  for (let index = start; index < end; index++) {
    const card = cards[index]!
    const choice = (kind: string) => {
      const answer = answers[`i${index}_${kind}`]
      if (!answer) throw new SelectionUnavailable('Jev response omitted an item answer')
      return answer.choice
    }
    const fit = choice('fit')
    const condition = choice('condition')
    const evidence = choice('evidence')
    const rent = bounded ? choice('rent') : undefined
    let risk = choice('risk')
    if (rent === 'period_only' && (risk === 'missing' || risk === 'none')) risk = 'rental_period_missing'
    const textPrice = card.budgetTextEvidence != null
    const rentalLead = textPrice || rent === 'period_only' || risk === 'rental_period_missing'
    if (fit === 'no' || evidence === 'missing' || rent === 'unverified' || (rentalLead && !spec.allowRentalLeads) || ['incompatible', 'price_conflict', 'rental_unconfirmed'].includes(risk)) continue
    const finalFit = fit === 'direct' && (textPrice || ['missing', 'suspicious', 'rental_period_missing'].includes(risk)) ? 'possible' : fit
    if (finalFit !== 'direct' && finalFit !== 'possible') throw new SelectionUnavailable('Jev fit is invalid')
    const warnings: string[] = []
    if (condition === 'unknown') warnings.push('Состояние в источнике не указано.')
    if (condition === 'damaged') warnings.push('В объявлении указано повреждение или неисправность.')
    if (evidence === 'weak') warnings.push('Важные характеристики или вариант не подтверждены.')
    if (risk === 'missing') warnings.push('Материальная деталь запроса отсутствует в описании.')
    if (risk === 'suspicious') warnings.push('В источнике есть конкретный сигнал риска; проверьте объявление до покупки.')
    if (risk === 'rental_period_missing' || rent === 'period_only') warnings.push('Период аренды в объявлении не указан; уточните, за какой срок указана цена.')
    if (textPrice) warnings.push('Цена указана только в тексте объявления; уточните её у продавца.')
    const score = (finalFit === 'direct' ? 100 : 45)
      + (evidenceScores[evidence] ?? 0)
      + (conditionScores[condition] ?? 0)
      + (riskScores[risk] ?? 0)
    selected.push({ ...card, decision: { fit: finalFit, condition, evidence, risk, warnings, rank: score } })
  }
  return selected
}
