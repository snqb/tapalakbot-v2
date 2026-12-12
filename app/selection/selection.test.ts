import { describe, expect, test } from 'bun:test'
import type { Card, Spec } from '../domain'
import { annotate } from './decision'
import { planBatches } from './batch'
import { parseUniqueJson } from './json'
import { validateResponse } from './validation'

const spec: Spec = { userWant: 'офис', queries: [], allowRentalLeads: true, priceMax: 20000 }
const card: Card = { id: 'x', title: 'Офис', desc: 'Аренда офиса', url: 'https://example.test/x', images: [] }

describe('selection boundary', () => {
  test('packs complete escaped UTF-16 bodies without exceeding limits', () => {
    const cards = Array.from({ length: 25 }, (_, i) => ({ ...card, id: String(i), desc: '😀"'.repeat(300) }))
    const batches = planBatches('typesafe/jev-1.13', spec.userWant, cards, true, true)
    expect(batches.length).toBeGreaterThan(1)
    for (const batch of batches) {
      expect(batch.body.length).toBeLessThanOrEqual(30000)
      expect(batch.size).toBeLessThanOrEqual(20)
      expect(Object.keys(JSON.parse(batch.body).questions)).toEqual(Object.keys(batch.questions))
    }
    expect(() => planBatches('m', 'q', [{ ...card, desc: '😀'.repeat(16000) }], false, false)).toThrow()
  })
  test('rejects duplicate and partial answer keys', () => {
    expect(() => parseUniqueJson('{"answers":{"i0_fit":{},"i0_fit":{}}}')).toThrow()
    const questions = planBatches('m', 'q', [card], false, false)[0]!.questions
    expect(() => validateResponse({ model: 'm', answers: {} }, questions)).toThrow()
  })
  test('rental period only stays possible and contradictions cannot be revived', () => {
    const answer = (choice: string) => ({ choice, confidence: 0.8 })
    const answers = { i0_fit: answer('direct'), i0_condition: answer('used'), i0_evidence: answer('strong'), i0_risk: answer('none'), i0_rent: answer('period_only') }
    const matches = annotate([card], answers, spec, true)
    expect(matches[0]?.decision.fit).toBe('possible')
    expect(matches[0]?.decision.warnings.join(' ')).toContain('Период аренды')
    const suspicious = { ...answers, i0_risk: answer('suspicious') }
    expect(annotate([card], suspicious, {...spec,allowRentalLeads:false}, true)).toEqual([])
    expect(annotate([card], suspicious, spec, true)[0]?.decision.warnings.join(' ')).toContain('Период аренды')
    expect(annotate([card], { ...answers, i0_risk: answer('price_conflict') }, spec, true)).toEqual([])
    expect(annotate([card], { ...answers, i0_fit: answer('no') }, spec, true)).toEqual([])
  })
})
